//! Candidate adapter for the existing centralized native dispatcher, not a new IPC.
//! Each fixed operation runs in a savepoint. Existing V2 validators stay in force.
use serde_json::Value;
use sha2::{Digest,Sha256};
use sqlx::{Acquire,Sqlite,Transaction};
use crate::dreaming_write_contract_053 as contract;
use crate::field_guide_single_write::verify_published_single_guide;

#[derive(Clone,Copy)]
pub(crate) enum Operation { Insert, ProgressV1, ProgressV2, MemoryV1, AnalysisV2, MemoryV2 }
impl Operation {
    fn sql(self)->&'static str { match self {
        Self::Insert=>contract::DREAMING_SINGLE_INSERT_RUN_02,
        Self::ProgressV1=>contract::DREAMING_SINGLE_UPDATE_RUN_02,
        Self::ProgressV2=>contract::DREAMING_SINGLE_V2_UPDATE_RUN_02,
        Self::MemoryV1=>contract::DREAMING_SINGLE_SETTLE_MEMORY_02,
        Self::AnalysisV2=>contract::DREAMING_SINGLE_V2_SETTLE_02,
        Self::MemoryV2=>contract::DREAMING_SINGLE_V2_SETTLE_MEMORY_02,
    }}
}
fn db(e:sqlx::Error)->String {e.to_string()}
fn text(v:&[Value], i:usize)->Result<&str,String>{v.get(i).and_then(Value::as_str).ok_or_else(||format!("Invalid Dreaming argument {i}"))}
fn digest(s:&str)->String{format!("{:x}",Sha256::digest(s.as_bytes()))}
fn hash(s:&str,h:&str)->Result<(),String>{if digest(s)==h {Ok(())}else{Err("Invalid Dreaming content or snapshot SHA-256".into())}}
fn parse(s:&str)->Result<Value,String>{serde_json::from_str(s).map_err(|e|e.to_string())}
fn member<'a>(v:&'a Value,k:&str)->Result<&'a str,String>{v.get(k).and_then(Value::as_str).ok_or_else(||format!("Missing Dreaming {k}"))}
fn optional<'a>(v:&'a Value,k:&str)->Result<Option<&'a str>,String>{match v.get(k){Some(Value::Null)=>Ok(None),Some(Value::String(s))=>Ok(Some(s)),_=>Err(format!("Missing or invalid Dreaming {k}"))}}

// Mirror contract-2 JSON type checks at the native entry point.  Relying
// solely on SQLite equality is unsafe: a JSON number can compare equal to a
// TEXT identity through column affinity.  Historical snapshots are untouched.
fn validate_new_route_shape(snapshot:&Value)->Result<(),String>{
    let route=snapshot.pointer("/preparation/route").and_then(Value::as_object)
        .ok_or_else(||"Missing or non-object Dreaming Viewer route".to_string())?;
    for key in ["provider","providerConfigId","credentialFingerprint","modelId"]{
        match route.get(key){
            Some(Value::String(value)) if !value.is_empty()=>{},
            _=>return Err(format!("Missing or non-text Dreaming Viewer route {key}")),
        }
    }
    match route.get("normalizedBaseUrl"){
        None|Some(Value::Null)|Some(Value::String(_))=>Ok(()),
        _=>Err("Dreaming Viewer route normalizedBaseUrl must be text or null".into()),
    }
}

async fn stored_snapshot(tx:&mut Transaction<'_,Sqlite>,rid:&str,profile:&str,viewer:&str,version:i64)->Result<(),String>{
    let (snapshot,sha):(String,String)=sqlx::query_as("SELECT snapshot_json,snapshot_sha256 FROM dreaming_runs WHERE id=? AND profile_id=? AND viewer_id=? AND json_extract(snapshot_json,'$.version')=?")
        .bind(rid).bind(profile).bind(viewer).bind(version).fetch_one(&mut **tx).await.map_err(db)?;
    hash(&snapshot,&sha)
}

pub(crate) async fn execute(tx:&mut Transaction<'_,Sqlite>,op:Operation,values:Vec<Value>)->Result<u64,String>{
    let mut sp=tx.begin().await.map_err(db)?;
    match execute_inner(&mut sp,op,values).await {
        Ok(rows)=>{sp.commit().await.map_err(db)?;Ok(rows)},
        Err(message)=>{sp.rollback().await.map_err(|e|format!("{message}; rollback: {e}"))?;Err(message)}
    }
}
async fn execute_inner(tx:&mut Transaction<'_,Sqlite>,op:Operation,values:Vec<Value>)->Result<u64,String>{
    let mut memory:Option<(String,String,Value,Option<String>,String)>=None;
    match op {
        Operation::Insert=>{
            let raw=text(&values,3)?;hash(raw,text(&values,4)?)?;let snapshot=parse(raw)?;
            if snapshot["fieldGuideContractVersion"].as_i64()!=Some(2) || !matches!(snapshot["version"].as_i64(),Some(1|2)) {return Err("New run requires single Field Guide contract".into());}
            validate_new_route_shape(&snapshot)?;
            // Both document hashes must be real. The BEFORE INSERT trigger compares
            // each content to the authoritative version or exact factory/Clean Start seed
            // in this transaction; a self-consistent caller-supplied hash is not authority.
            for key in ["fieldGuide", "viewerNotes"] {
                let doc=&snapshot["preparation"]["memory"][key];
                hash(member(doc,"content")?,member(doc,"sha256")?)?;
            }
            crate::dreaming_v2_storage::validate_insert(&values)?;
            crate::dreaming_v2_storage::validate_new_catalog(tx,&values).await?;
        },
        Operation::ProgressV1|Operation::ProgressV2=>{
            let v2=matches!(op,Operation::ProgressV2);
            stored_snapshot(tx,text(&values,1)?,text(&values,2)?,text(&values,3)?,if v2{2}else{1}).await?;
            if v2 {crate::dreaming_v2_storage::validate_progress(&values)?;crate::dreaming_v2_storage::validate_existing_run(tx,&values).await?;}
        },
        Operation::AnalysisV2=>{
            crate::dreaming_v2_storage::validate_settlement(tx,&values).await?;
        },
        Operation::MemoryV1|Operation::MemoryV2=>{
            let v2=matches!(op,Operation::MemoryV2);
            let (rid,stage,plan,vid,profile,viewer)=if v2{(0,1,2,3,5,6)}else{(1,0,4,3,2,6)};
            let run=text(&values,rid)?;let stage=text(&values,stage)?;let plan=parse(text(&values,plan)?)?;
            let viewer=text(&values,viewer)?;
            stored_snapshot(tx,run,text(&values,profile)?,viewer,if v2{2}else{1}).await?;
            if v2{crate::dreaming_v2_storage::validate_document(tx,&values).await?;}
            else if plan.get("v2").is_some(){return Err("V2 memory requires the dedicated Dreaming write".into());}
            if stage=="field_guide"{
                if let Some(content)=plan.get("content").and_then(Value::as_str){hash(content,member(&plan,"contentSha256")?)?;}
                let requested=match &values[vid]{Value::Null=>None,Value::String(s)=>Some(s.clone()),_=>return Err("Invalid Field Guide result ID".into())};
                memory=Some((run.to_owned(),stage.to_owned(),plan,requested,viewer.to_owned()));
            }
        },
    }
    let mut query=sqlx::query(op.sql());
    for value in values {query=match value {
        Value::Null=>query.bind(Option::<String>::None),
        Value::Bool(v)=>query.bind(v),
        Value::Number(v)=>if let Some(i)=v.as_i64(){query.bind(i)}else if let Some(u)=v.as_u64(){if u<=i64::MAX as u64{query.bind(u as i64)}else{query.bind(u as f64)}}else{query.bind(v.as_f64().unwrap_or_default())},
        Value::String(v)=>query.bind(v),
        structured=>query.bind(structured.to_string()),
    };}
    let rows=query.execute(&mut **tx).await.map_err(db)?.rows_affected();
    if rows>0 {
        if let Some((run,stage,plan,requested,viewer))=memory {
            let (status,id):(String,Option<String>)=sqlx::query_as("SELECT status,version_id FROM dreaming_memory_settlements WHERE run_id=? AND stage=?")
                .bind(&run).bind(&stage).fetch_one(&mut **tx).await.map_err(db)?;
            if status=="updated" {
                let id=id.as_deref().ok_or_else(||"Missing published Field Guide ID".to_string())?;
                if requested.as_deref()!=Some(id){return Err("Wrong published Field Guide ID".into());}
                verify_published_single_guide(tx,id,&viewer,optional(&plan,"expectedGuideId")?,"dreaming").await?;
                let (content,sha):(String,String)=sqlx::query_as("SELECT content,content_sha256 FROM field_guide_versions WHERE id=? AND ai_identity_id=? AND is_archived=0")
                    .bind(id).bind(&viewer).fetch_one(&mut **tx).await.map_err(db)?;
                if content!=member(&plan,"content")? || sha!=member(&plan,"contentSha256")? {return Err("Published Field Guide differs from accepted plan".into());}
            }
        }
    }
    Ok(rows)
}

#[cfg(test)]
mod route_shape_tests {
    use super::validate_new_route_shape;
    use serde_json::{json,Value};

    #[test]
    fn new_dreaming_route_types_are_strict() {
        let good=json!({"preparation":{"route":{
            "provider":"openrouter","providerConfigId":"pc", "credentialFingerprint":"fp",
            "modelId":"123", "normalizedBaseUrl":"https://openrouter.ai/api/v1"
        }}});
        assert!(validate_new_route_shape(&good).is_ok());
        for field in ["provider","providerConfigId","credentialFingerprint","modelId"] {
            for invalid in [json!(123),json!(false),json!([]),json!({}),Value::Null,json!("")] {
                let mut mutated=good.clone();
                mutated["preparation"]["route"][field]=invalid;
                assert!(validate_new_route_shape(&mutated).is_err(),"{field}");
            }
        }
        for invalid in [json!(123),json!(false),json!([]),json!({})] {
            let mut mutated=good.clone();
            mutated["preparation"]["route"]["normalizedBaseUrl"]=invalid;
            assert!(validate_new_route_shape(&mutated).is_err());
        }
        let mut no_url=good.clone();
        no_url["preparation"]["route"].as_object_mut().unwrap().remove("normalizedBaseUrl");
        assert!(validate_new_route_shape(&no_url).is_ok());
        no_url["preparation"]["route"]["normalizedBaseUrl"]=Value::Null;
        assert!(validate_new_route_shape(&no_url).is_ok());
        no_url["preparation"]["route"]=json!(123);
        assert!(validate_new_route_shape(&no_url).is_err());
    }
}
