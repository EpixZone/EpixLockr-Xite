//! Local, line-oriented transport for the opt-in upload integration test.
//! Every file operation uses the node's normal page command registry.
use epix_ui::{state::AppState, CommandRegistry, WsSession};
use serde_json::{json, Value};
use std::io::{self, BufRead, Write};

#[tokio::main]
async fn main() {
    let workspace =
        std::env::var_os("LOCKR_TEST_PROFILE").expect("run through scale.native.py --uploads");
    let root = std::path::PathBuf::from(workspace).join("profile");
    let state = AppState::with_data_dir("upload-test", &root);
    let address = if let Some(address) = std::env::args().nth(1) {
        assert_eq!(state.restore_xites().await, 1);
        address
    } else {
        let (address, key) = state.create_xite().await.unwrap();
        let mut manifest = state.content(&address).await.unwrap();
        let template: Value =
            serde_json::from_str(include_str!("../content.json-default")).unwrap();
        for field in [
            "optional",
            "optional_tree",
            "ignore",
            "distribution",
            "merged_type",
        ] {
            manifest[field] = template[field].clone();
        }
        manifest["includes"] = json!({});
        state
            .write_file(
                &address,
                "content.json",
                &serde_json::to_vec(&manifest).unwrap(),
            )
            .await
            .unwrap();
        state
            .write_file(
                &address,
                "data/catalog.json",
                include_bytes!("../data-default/catalog.json"),
            )
            .await
            .unwrap();
        state.sign_xite(&address, &key).await.unwrap();
        let owner = state.test_support_link_identity("uploadtest.epix").await;
        state.identity_select(&address, Some(&owner)).await.unwrap();
        state.persist_xites().await;
        state.save_user().await;
        address
    };
    let page = WsSession::new_wrapper(state.clone(), Some(address.clone()));
    let registry = CommandRegistry::with_defaults();
    writeln!(io::stdout(), "reply:{}", json!({"address": address})).unwrap();
    io::stdout().flush().unwrap();
    for line in io::stdin().lock().lines() {
        let (name, params): (String, Value) = serde_json::from_str(&line.unwrap()).unwrap();
        let reply = registry
            .dispatch(&page, &name, &params, 1)
            .await
            .unwrap_or_else(|error| json!({"error":error}));
        writeln!(io::stdout(), "reply:{reply}").unwrap();
        io::stdout().flush().unwrap();
    }
}
