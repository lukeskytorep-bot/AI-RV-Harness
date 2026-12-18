use std::{collections::{HashMap, HashSet}, future::Future, sync::{LazyLock, Mutex}, time::{Duration, SystemTime, UNIX_EPOCH}};

use futures_util::future::{AbortHandle, Abortable};
use reqwest::{Client, RequestBuilder};
use serde_json::Value;

use super::ProviderCallError;
use super::errors::{provider_error_metadata, request_error, safe_provider_error};
use super::validation::validate_request_id;

#[derive(Default)]
struct ChatCancellationRegistry {
    active: HashMap<String, AbortHandle>,
    cancelled_before_start: HashSet<String>,
}

static CHAT_CANCELLATIONS: LazyLock<Mutex<ChatCancellationRegistry>> =
    LazyLock::new(|| Mutex::new(ChatCancellationRegistry::default()));

static HTTP_CLIENT: LazyLock<Result<Client, String>> = LazyLock::new(|| {
    Client::builder()
        .connect_timeout(Duration::from_secs(30))
        // Do not identify the application or its version to provider endpoints.
        .build()
        .map_err(|error| error.to_string())
});

pub(super) fn client() -> Result<&'static Client, String> {
    HTTP_CLIENT.as_ref().map_err(Clone::clone)
}

const MAX_RETRY_AFTER_MS: u64 = 30_000;

pub(super) fn retry_after_ms(headers: &reqwest::header::HeaderMap) -> Option<u64> {
    let value = headers.get(reqwest::header::RETRY_AFTER)?.to_str().ok()?.trim();
    retry_after_value_ms_at(value, SystemTime::now())
}

pub(super) fn retry_after_value_ms_at(value: &str, now: SystemTime) -> Option<u64> {
    uncapped_delay(value, now).map(|ms| ms.min(MAX_RETRY_AFTER_MS))
}

pub(super) fn ttt_retry_ms(headers: &reqwest::header::HeaderMap) -> Option<u64> {
    uncapped_delay(headers.get(reqwest::header::RETRY_AFTER)?.to_str().ok()?, SystemTime::now())
}

fn uncapped_delay(value: &str, now: SystemTime) -> Option<u64> {
    let value = value.trim();
    if let Ok(seconds) = value.parse::<u64>() {
        return Some(seconds.saturating_mul(1_000));
    }
    let target = parse_http_date(value)?;
    let delay = match target.duration_since(now) {
        Ok(duration) => duration.as_millis().min(u128::from(u64::MAX)) as u64,
        Err(_) => 0,
    };
    Some(delay)
}

fn parse_http_date(value: &str) -> Option<SystemTime> {
    // Retry-After only needs the current HTTP-date wire format here. Legacy
    // RFC 850/asctime forms deliberately fall back to the normal jitter/backoff
    // instead of maintaining a second date-parser implementation in transport.
    parse_imf_fixdate(value)
}

fn parse_imf_fixdate(value: &str) -> Option<SystemTime> {
    let parts = value.split_whitespace().collect::<Vec<_>>();
    if parts.len() != 6
        || parts[0].len() != 4
        || !parts[0].ends_with(',')
        || parts[1].len() != 2
        || parts[2].len() != 3
        || parts[3].len() != 4
        || parts[4].len() != 8
        || parts[4].as_bytes().get(2) != Some(&b':')
        || parts[4].as_bytes().get(5) != Some(&b':')
        || !parts[5].eq_ignore_ascii_case("GMT")
    {
        return None;
    }
    system_time_from_http_parts(
        parts[3].parse().ok()?,
        month_number(parts[2])?,
        parts[1].parse().ok()?,
        parts[4],
    )
}

fn system_time_from_http_parts(year: i32, month: u32, day: u32, time: &str) -> Option<SystemTime> {
    let hms = time.split(':').collect::<Vec<_>>();
    if hms.len() != 3 {
        return None;
    }
    let hour = hms[0].parse::<u32>().ok()?;
    let minute = hms[1].parse::<u32>().ok()?;
    let second = hms[2].parse::<u32>().ok()?;
    if !(1..=12).contains(&month)
        || day == 0
        || day > days_in_month(year, month)
        || hour > 23
        || minute > 59
        || second > 60
    {
        return None;
    }
    let days = days_from_civil(year, month, day);
    let seconds = days
        .checked_mul(86_400)?
        .checked_add(i64::from(hour) * 3_600)?
        .checked_add(i64::from(minute) * 60)?
        .checked_add(i64::from(second))?;
    if seconds >= 0 {
        UNIX_EPOCH.checked_add(Duration::from_secs(seconds as u64))
    } else {
        UNIX_EPOCH.checked_sub(Duration::from_secs(seconds.unsigned_abs()))
    }
}

fn month_number(value: &str) -> Option<u32> {
    match value.to_ascii_lowercase().as_str() {
        "jan" => Some(1),
        "feb" => Some(2),
        "mar" => Some(3),
        "apr" => Some(4),
        "may" => Some(5),
        "jun" => Some(6),
        "jul" => Some(7),
        "aug" => Some(8),
        "sep" => Some(9),
        "oct" => Some(10),
        "nov" => Some(11),
        "dec" => Some(12),
        _ => None,
    }
}

fn days_in_month(year: i32, month: u32) -> u32 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if is_leap_year(year) => 29,
        2 => 28,
        _ => 0,
    }
}

fn is_leap_year(year: i32) -> bool {
    year % 4 == 0 && (year % 100 != 0 || year % 400 == 0)
}

// Howard Hinnant's civil-date conversion, returning days relative to 1970-01-01.
fn days_from_civil(year: i32, month: u32, day: u32) -> i64 {
    let adjusted_year = year - if month <= 2 { 1 } else { 0 };
    let era = if adjusted_year >= 0 { adjusted_year } else { adjusted_year - 399 } / 400;
    let year_of_era = adjusted_year - era * 400;
    let shifted_month = i64::from(month) + if month > 2 { -3 } else { 9 };
    let day_of_year = (153 * shifted_month + 2) / 5 + i64::from(day) - 1;
    let day_of_era = i64::from(year_of_era) * 365
        + i64::from(year_of_era / 4)
        - i64::from(year_of_era / 100)
        + day_of_year;
    i64::from(era) * 146_097 + day_of_era - 719_468
}

pub(super) async fn json_response(response: reqwest::Response, secret: &str) -> Result<(Value, Option<String>), String> {
    let status = response.status();
    let retry_after_ms = retry_after_ms(response.headers());
    let request_id = response
        .headers()
        .get("x-request-id")
        .or_else(|| response.headers().get("request-id"))
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);
    let body = response.text().await.map_err(|error| format!("provider response body read failed: {error}"))?;
    if !status.is_success() {
        return Err(safe_provider_error(status, &body, secret, retry_after_ms));
    }
    let value = serde_json::from_str(&body).map_err(|_| "provider returned invalid JSON".to_string())?;
    Ok((value, request_id))
}

async fn chat_json_response(response: reqwest::Response, secret: &str) -> Result<(Value, Option<String>), ProviderCallError> {
    chat_json_response_with_limit(response,secret,None).await
}
pub(super) async fn chat_json_response_with_limit(mut response:reqwest::Response,secret:&str,limit:Option<usize>)->Result<(Value,Option<String>),ProviderCallError>{
    let status = response.status();
    let retry_after_ms = retry_after_ms(response.headers());
    let rv_delay = ttt_retry_ms(response.headers());
    let request_id = response
        .headers()
        .get("x-request-id")
        .or_else(|| response.headers().get("request-id"))
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);
    let body=if let Some(limit)=limit {
        let mut bytes=Vec::new();
        while let Some(chunk)=response.chunk().await.map_err(|e|request_error(e,"reading_body"))? {
            if bytes.len().saturating_add(chunk.len())>limit {return Err(ProviderCallError::new("response_body_too_large","Ollama Cloud response exceeds 16 MiB","reading_body"));}
            bytes.extend_from_slice(&chunk);
        }
        String::from_utf8(bytes).map_err(|_|ProviderCallError::new("invalid_provider_json","Ollama Cloud response is not UTF-8","reading_body"))?
    }else{response.text().await.map_err(|error| {
        let mut failure=request_error(error,"reading_body");failure.metadata.provider_request_id=request_id.clone().map(String::into_boxed_str);failure
    })?};
    if limit.is_some() && !secret.is_empty() && (request_id.as_ref().is_some_and(|id|id.contains(secret)) || body.contains(secret) || serde_json::from_str::<Value>(&body).is_ok_and(|v|crate::native_connection_settings::ensure_metadata_has_no_secret(&v,Some(secret)).is_err())) {
        let mut failure=ProviderCallError::new("provider_error","Ollama Cloud response contains credential material","validating_response");
        failure.metadata.response_evidence=Some(super::response_evidence::finished(None,None,"body_read"));
        return Err(failure);
    }
    if !status.is_success() {
        let parsed = serde_json::from_str::<Value>(&body).ok();
        let (provider_error_type, provider_code) = parsed.as_ref().map(provider_error_metadata).unwrap_or_default();
        let mut failure = ProviderCallError::new(
            "http_status",
            safe_provider_error(status, &body, secret, retry_after_ms),
            "reading_body",
        );
        failure.metadata.http_status = Some(status.as_u16());
        failure.metadata.provider_error_type = provider_error_type;
        failure.metadata.provider_code = provider_code;
        failure.metadata.ttt_retry_ms = rv_delay;
        failure.metadata.retry_after_ms = retry_after_ms;
        failure.metadata.response_evidence = Some(super::response_evidence::finished(parsed.as_ref(), request_id.as_deref(), "body_read"));
        failure.metadata.provider_request_id = request_id.map(String::into_boxed_str);
        return Err(failure);
    }
    let value = serde_json::from_str(&body).map_err(|error| {
        let mut failure = ProviderCallError::new(
            "invalid_provider_json",
            format!("provider returned invalid JSON: {error}"),
            "parsing_body",
        );
        failure.metadata.provider_request_id = request_id.clone().map(String::into_boxed_str);
        failure.metadata.response_evidence = Some(super::response_evidence::finished(None, request_id.as_deref(), "body_read"));
        failure
    })?;
    Ok((value, request_id))
}

pub(super) async fn run_cancellable_chat_request<T, F>(
    request_id: Option<&str>,
    cancellation_phase: &'static str,
    request: F,
) -> Result<T, ProviderCallError>
where
    F: Future<Output = Result<T, ProviderCallError>>,
{
    let Some(request_id) = request_id else {
        return request.await;
    };
    validate_request_id(request_id).map_err(ProviderCallError::configuration)?;
    let (handle, registration) = AbortHandle::new_pair();
    {
        let mut registry = CHAT_CANCELLATIONS
            .lock()
            .map_err(|_| ProviderCallError::configuration("provider cancellation registry is unavailable"))?;
        if registry.cancelled_before_start.remove(request_id) {
            return Err(ProviderCallError::new("cancelled", "provider request cancelled", "before_dispatch"));
        }
        if registry.active.insert(request_id.to_string(), handle).is_some() {
            return Err(ProviderCallError::configuration("duplicate provider request id"));
        }
    }
    let result = Abortable::new(request, registration).await;
    CHAT_CANCELLATIONS
        .lock()
        .map_err(|_| ProviderCallError::configuration("provider cancellation registry is unavailable"))?
        .active
        .remove(request_id);
    match result {
        Ok(response) => response,
        Err(_) => Err(ProviderCallError::new("cancelled", "provider request cancelled", cancellation_phase)),
    }
}

pub(super) async fn send_chat_request(builder: RequestBuilder, request_id: Option<&str>, secret: &str) -> Result<(Value, Option<String>), ProviderCallError> {
    run_cancellable_chat_request(request_id, "awaiting_headers", async {
        let response = builder.send().await.map_err(|error| request_error(error, "awaiting_headers"))?;
        chat_json_response(response, secret).await
    }).await
}

pub(super) async fn send_cloud_chat_request(builder:RequestBuilder,request_id:Option<&str>,secret:&str)->Result<(Value,Option<String>),ProviderCallError>{
    run_cancellable_chat_request(request_id,"awaiting_headers",async {
        let response=builder.send().await.map_err(|e|request_error(e,"awaiting_headers"))?;
        chat_json_response_with_limit(response,secret,Some(crate::native_generation_contract::MAX_BODY_BYTES)).await
    }).await
}

pub(super) fn cancel_request(request_id: String) -> Result<bool, String> {
    validate_request_id(&request_id)?;
    let mut registry = CHAT_CANCELLATIONS
        .lock()
        .map_err(|_| "provider cancellation registry is unavailable".to_string())?;
    let handle = registry.active.remove(&request_id);
    if let Some(handle) = handle {
        handle.abort();
        Ok(true)
    } else {
        if registry.cancelled_before_start.len() >= 1024 {
            registry.cancelled_before_start.clear();
        }
        registry.cancelled_before_start.insert(request_id);
        Ok(false)
    }
}

#[cfg(test)]
mod cloud_tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    async fn fixture(body:Vec<u8>)->(String,tokio::task::JoinHandle<()>) {
        let listener=tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();let url=format!("http://{}",listener.local_addr().unwrap());
        let task=tokio::spawn(async move {let (mut socket,_)=listener.accept().await.unwrap();let mut request=[0;4096];let n=socket.read(&mut request).await.unwrap();assert!(String::from_utf8_lossy(&request[..n]).contains("Bearer fixture-secret"));socket.write_all(format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",body.len()).as_bytes()).await.unwrap();let _=socket.write_all(&body).await;});(url,task)
    }
    #[tokio::test] async fn hosted_body_limit_stops_read_without_claiming_finished_response(){
        let (url,task)=fixture(vec![b' ';crate::native_generation_contract::MAX_BODY_BYTES+1]).await;
        let error=send_cloud_chat_request(client().unwrap().get(url).bearer_auth("fixture-secret"),Some("cloud-body-limit"),"fixture-secret").await.unwrap_err();assert_eq!(error.code.as_ref(),"response_body_too_large");assert!(error.metadata.response_evidence.is_none());task.abort();
    }
    #[tokio::test] async fn hosted_json_uses_cancellation_registry_and_body_finished_boundary(){
        let (url,task)=fixture(br#"{"done":true,"done_reason":"stop"}"#.to_vec()).await;
        let (payload,_)=send_cloud_chat_request(client().unwrap().get(url).bearer_auth("fixture-secret"),Some("cloud-success"),"fixture-secret").await.unwrap();assert_eq!(payload["done"],true);task.await.unwrap();
        assert!(!cancel_request("cloud-before-dispatch".into()).unwrap());let error=send_cloud_chat_request(client().unwrap().get("http://127.0.0.1:1"),Some("cloud-before-dispatch"),"fixture-secret").await.unwrap_err();assert_eq!(error.code.as_ref(),"cancelled");assert_eq!(error.phase.as_ref(),"before_dispatch");
    }
    #[tokio::test] async fn hosted_error_cannot_expose_a_secret_through_metadata(){
        let (url,task)=fixture(br#"{"error":{"type":"fixture-secret","code":"fixture-secret"}}"#.to_vec()).await;
        let error=send_cloud_chat_request(client().unwrap().get(url).bearer_auth("fixture-secret"),Some("cloud-secret-reflection"),"fixture-secret").await.unwrap_err();assert!(!serde_json::to_string(&error).unwrap().contains("fixture-secret"));assert!(error.metadata.response_evidence.is_some());task.await.unwrap();
    }

}
