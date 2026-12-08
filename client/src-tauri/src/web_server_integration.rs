//! Explicit offline fixture for independent Stage E browser execution. It uses
//! production report routes/cache with a loopback upstream and the real dist.
use super::*;
use serde_json::{json, Value};
use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicUsize, Ordering},
        Mutex as StdMutex,
    },
};

#[derive(Default)]
struct Upstream {
    items: StdMutex<Vec<Value>>,
    tickets: StdMutex<Vec<Value>>,
    reads: AtomicUsize,
    writes: AtomicUsize,
}
async fn upstream(
    State(s): State<Arc<Upstream>>,
    method: Method,
    uri: axum::http::Uri,
    body: axum::body::Bytes,
) -> axum::response::Response {
    if method == Method::POST {
        s.writes.fetch_add(1, Ordering::Relaxed);
        let Ok(data) = serde_json::from_slice::<Value>(&body) else {
            return StatusCode::BAD_REQUEST.into_response();
        };
        let names = data["itemNames"].as_array().cloned().unwrap_or_default();
        if uri.path() == "/api/shop/shop/items/batch" {
            let mut stored = s.items.lock().unwrap();
            let records=names.iter().map(|name| {
                let id=format!("s{}",stored.len()+1);
                stored.push(json!({"id":id,"item_name":name,"star_code":data["starCode"],"author_name":"Synthetic fixture","status":"active","created_at":chrono::Utc::now().to_rfc3339()}));
                json!({"id":id,"itemName":name,"ownerToken":"synthetic-owner"})
            }).collect::<Vec<_>>();
            return Json(json!({"data":records})).into_response();
        }
        if uri.path() == "/api/tickets" {
            let mut stored = s.tickets.lock().unwrap();
            let id = format!("v{}", stored.len() + 1);
            stored.push(json!({"id":id,"type":"vegetable_price","star_code":data["starCode"],"author_name":"Synthetic fixture","additional_data":data["additionalData"],"created_at":chrono::Utc::now().to_rfc3339()}));
            return Json(json!({"data":{"id":id,"ownerToken":"synthetic-owner"}})).into_response();
        }
        return StatusCode::FORBIDDEN.into_response();
    }
    s.reads.fetch_add(1, Ordering::Relaxed);
    let items = if uri.path() == "/api/tickets" {
        s.tickets.lock().unwrap().clone()
    } else {
        s.items.lock().unwrap().clone()
    };
    Json(json!({"data":{"pagination":{"page":1,"limit":50,"total":items.len()},"items":items}}))
        .into_response()
}

#[test]
#[ignore = "Explicit isolated UI fixture; requires MAAPETIT_INTEGRATION_ROOT and current client/dist"]
fn stage_d_real_axum_browser_fixture() {
    tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build().unwrap().block_on(async {
        let root=PathBuf::from(std::env::var_os("MAAPETIT_INTEGRATION_ROOT").expect("private fixture root required"));
        assert!(root.is_absolute());std::fs::create_dir_all(&root).unwrap();
        assert!(!root.join("stop").exists(),"choose a fresh fixture root");
        let dist=PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../dist");assert!(dist.join("index.html").is_file());
        let upstream_state=Arc::new(Upstream::default());
        let source=tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let upstream_port=source.local_addr().unwrap().port();
        let source_app=Router::new().fallback(axum::routing::any(upstream)).with_state(upstream_state.clone());
        let source_task=tokio::spawn(async move {axum::serve(source,source_app).await.unwrap();});
        let aggregator=Arc::new(AggregatorState::loopback_fixture(&format!("http://127.0.0.1:{upstream_port}")));
        let listener=tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();let port=listener.local_addr().unwrap().port();
        let fetch_state=aggregator.clone();let metric_state=upstream_state.clone();let cache_state=aggregator.clone();
        let routes:Router=aggregator_auto_report_routes(AutoReportRouteState{aggregator:aggregator.clone(),root:Ok(root.clone())})
            .route("/aggregator/fetch",post(move |Json(request):Json<AggregatorFetchRequest>| {
                let s=fetch_state.clone();async move {match s.fetch(request).await {Ok(result)=>Json(result).into_response(),Err(error)=>aggregator_http_error(error)}}
            }))
            .route("/aggregator/status",get(move ||{let s=cache_state.clone();async move {Json(s.status().await)}}))
            .route("/aggregator/icon",get(||async{StatusCode::NOT_FOUND}))
            .route("/aggregator/mutate",post(||async{StatusCode::FORBIDDEN}))
            .route("/interface",get(||async{Json(json!({"interface":{"interface_version":2,"name":"KFXZ-9 fixture","version":"0.0.0","controller":[],"resource":[],"task":[]},"translations":{},"basePath":".","dataPath":".","backendOS":"windows","backendArch":"x86_64"}))}))
            .route("/config",get(||async{Json(json!({"version":"1.0","instances":[{"id":"synthetic","name":"Synthetic","controllerId":"","resourceIds":[],"tasks":[],"options":{}}],"settings":{"language":"en-US","theme":"light","setupVersion":1,"onboardingCompleted":true,"helpImproveSoftware":false,"helpImproveRouteTelemetry":false,"autoCheckUpdate":false}}))}))
            .route("/maa/initialized",get(||async{Json(json!({"initialized":false,"version":null}))}))
            .route("/maa/state",get(||async{Json(json!({"instances":{}}))}))
            .route("/account-state",get(||async{Json(json!({}))}))
            .route("/integration-metrics",get(move ||{let s=metric_state.clone();async move {Json(json!({"upstreamReads":s.reads.load(Ordering::Relaxed),"upstreamWrites":s.writes.load(Ordering::Relaxed)}))}}))
            .layer(middleware::from_fn_with_state(ApiOriginPolicy{actual_port:port,allow_lan_access:false},enforce_api_origin));
        let app=Router::new().nest("/api",routes).fallback_service(tower_http::services::ServeDir::new(&dist).not_found_service(tower_http::services::ServeFile::new(dist.join("index.html"))));
        std::fs::write(root.join("ready.json"),serde_json::to_vec(&json!({"port":port,"upstreamPort":upstream_port,"pid":std::process::id()})).unwrap()).unwrap();
        let stop=root.join("stop");let server=axum::serve(listener,app).with_graceful_shutdown(async move {
            let deadline=tokio::time::Instant::now()+Duration::from_secs(240);
            while !stop.exists() && tokio::time::Instant::now()<deadline {tokio::time::sleep(Duration::from_millis(100)).await;}
        });
        server.await.unwrap();source_task.abort();let _=source_task.await;
        println!("Fixture stopped; production report/cache routes and dist served only on loopback");
    });
}
