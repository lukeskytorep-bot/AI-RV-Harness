use super::{authenticated, endpoint, transport, ProviderCallError, ProviderKind, ProviderStreamEvent};
use reqwest::RequestBuilder;
use std::time::Duration;
use tauri::ipc::Channel;
use tokio::time::Instant;

// Never forward activity headers or replay a generation at a redirected URL.
pub(super) fn client() -> Result<&'static reqwest::Client, String> {
    static HTTP: std::sync::LazyLock<Result<reqwest::Client, String>> = std::sync::LazyLock::new(|| {
        reqwest::Client::builder().connect_timeout(Duration::from_secs(30))
            .redirect(reqwest::redirect::Policy::none()).build().map_err(|e| e.to_string())
    });
    HTTP.as_ref().map_err(Clone::clone)
}

fn idle_request(base: &str, secret: &str) -> Result<RequestBuilder, String> {
    let request = client()?.post(endpoint(base, "rv/idle")).timeout(Duration::from_secs(3));
    Ok(authenticated(request, ProviderKind::CustomOpenai, secret))
}

pub(super) async fn notify_idle(base: &str, secret: &str) -> Result<(), String> {
    idle_request(base, secret)?.send().await
        .map_err(|_| "RV idle notification unavailable".to_string())?;
    Ok(())
}

fn headers(builder: RequestBuilder, tag: &str, busy: bool) -> Result<RequestBuilder, ProviderCallError> {
    let builder = if busy { builder.header("X-RV-Run-State", "busy") } else { builder };
    match tag.split_once('/') {
        Some((activity @ ("rv" | "telepathy"), phase @ ("blind" | "reveal" | "post_chat"))) =>
            Ok(builder.header("X-RV-Activity", activity).header("X-RV-Phase", phase)),
        None if matches!(tag, "training" | "dreaming" | "chat") => Ok(builder.header("X-RV-Activity", tag)),
        None if tag == "unclassified" => Ok(builder),
        _ => Err(ProviderCallError::configuration("Invalid RV activity")),
    }
}

fn sleeping(error: &ProviderCallError) -> bool {
    error.code.as_ref() == "http_status" && error.metadata.http_status == Some(503)
        && error.metadata.provider_code.as_deref() == Some("SLEEPING")
        && error.metadata.semantic_output_started != Some(true)
}

async fn wait_ready(base: &str, secret: &str, retry_ms: u64) -> Result<(), ProviderCallError> {
    let url = endpoint(base, "ttt/status");
    let start = Instant::now();
    loop {
        tokio::time::sleep(Duration::from_secs(30)).await;
        let get = client().map_err(ProviderCallError::configuration)?.get(&url);
        let response = authenticated(get, ProviderKind::CustomOpenai, secret)
            .timeout(Duration::from_secs(15)).send().await
            .map_err(|_| ProviderCallError::configuration("TTT status unavailable"))?;
        if response.status() != reqwest::StatusCode::OK {
            return Err(ProviderCallError::configuration("TTT status request failed"));
        }
        let status = response.json::<serde_json::Value>().await
            .map_err(|_| ProviderCallError::configuration("Invalid TTT status response"))?;
        match status["status"].as_str() {
            Some("ready") if start.elapsed() >= Duration::from_millis(retry_ms) => return Ok(()),
            Some("sleeping" | "ready") => (),
            _ => return Err(ProviderCallError::configuration("Unknown TTT status")),
        }
    }
}

pub(super) struct Gateway<'a> {
    pub busy: bool,
    pub tag: &'a str,
    pub base: &'a str,
    pub secret: &'a str,
    pub id: Option<&'a str>,
    pub channel: &'a Channel<ProviderStreamEvent>,
}

impl Gateway<'_> {
    pub async fn run<T, F, Fut>(&self, builder: RequestBuilder, send: F) -> Result<T, ProviderCallError>
    where F: Fn(RequestBuilder) -> Fut, Fut: std::future::Future<Output = Result<T, ProviderCallError>> {
        let template = headers(builder, self.tag, self.busy)?;
        let mut deadline = None;
        loop {
            let post = template.try_clone().ok_or_else(|| ProviderCallError::configuration("Cannot copy RV request"))?;
            let failure = match send(post).await {
                Err(error) if sleeping(&error) => error,
                result => return result,
            };
            let end = *deadline.get_or_insert_with(|| Instant::now() + Duration::from_secs(600));
            let _ = self.channel.send(ProviderStreamEvent::TttWaiting);
            let waiting = wait_ready(self.base, self.secret, failure.metadata.ttt_retry_ms.unwrap_or_default());
            let result = tokio::time::timeout_at(end, transport::run_cancellable_chat_request(
                self.id, "awaiting_headers", waiting
            )).await;
            let _ = self.channel.send(ProviderStreamEvent::TttReady);
            result.map_err(|_| ProviderCallError::configuration("TTT wait exceeded 10 minutes"))??;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_sleep_signal_only() {
        let mut e = ProviderCallError::new("http_status", "SLEEPING", "awaiting_headers");
        e.metadata.http_status = Some(503);
        assert!(!sleeping(&e));
        e.metadata.provider_code = Some("SLEEPING".into());
        assert!(sleeping(&e));
        e.metadata.semantic_output_started = Some(true);
        assert!(!sleeping(&e));
    }
    #[test]
    fn headers_are_restricted() {
        let post = || reqwest::Client::new().post("http://localhost/v1/chat/completions");
        let req = headers(post(), "rv/blind", false).unwrap().build().unwrap();
        assert_eq!(req.headers()["x-rv-activity"], "rv");
        assert_eq!(req.headers()["x-rv-phase"], "blind");
        assert!(!headers(post(), "dreaming", false).unwrap().build().unwrap().headers().contains_key("x-rv-phase"));
        assert!(headers(post(), "chat/blind", false).is_err());
        assert!(!req.headers().contains_key("x-rv-run-state"));
        for tag in ["rv/blind", "rv/reveal", "telepathy/post_chat", "dreaming", "training", "unclassified"] {
            let req = headers(post(), tag, true).unwrap().build().unwrap();
            assert_eq!(req.headers()["x-rv-run-state"], "busy");
        }
    }

    #[test]
    fn idle_is_an_empty_authenticated_post() {
        let req = idle_request("https://example.test/v1/", "test-key").unwrap().build().unwrap();
        assert_eq!(req.method(), reqwest::Method::POST);
        assert_eq!(req.url().as_str(), "https://example.test/v1/rv/idle");
        assert_eq!(req.headers()["authorization"], "Bearer test-key");
        assert!(!req.headers().contains_key("x-rv-run-state"));
        assert!(req.body().is_none());
    }
}
