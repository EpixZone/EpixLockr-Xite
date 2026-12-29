//! Run via clone.native.py. No network runtime, peers, or publisher are attached.
use base64::{engine::general_purpose::STANDARD, Engine as _};
use epix_content::publisher;
use epix_core::Address;
use epix_ui::{command::WRAPPER_ID_BASE, state::AppState, CommandRegistry, WsSession};
use epix_xite::{Xite, XiteStorage};
use serde_json::{json, Value};
use std::{env, path::Path, sync::Arc};

const CATALOG: &str = "data/catalog.json";
const CLONE_TEMPLATE: &str = "content.json-default";
const USERS: &str = "data/users/content.json";
const MARKER: &str = "data/objects/version.bin";
const FILE_ID: &str = "0123456789abcdef0123456789abcdef";
const CHUNK: &[u8] = b"sample chunk";

fn read_json(storage: &XiteStorage, path: &str) -> Value {
    serde_json::from_slice(&storage.read(path).unwrap()).unwrap()
}

// Read back the on-disk manifests and verify the entire signer chain, including
// the permissions the parent grants to each child.
fn verify_chain(storage: &XiteStorage, address: &str, children: &[&str]) -> Value {
    let mut xite = Xite::new(Address::parse(address.to_owned()).unwrap(), storage.clone());
    assert!(xite.load_content().unwrap());
    for path in children {
        xite.verify_child_content(path, &storage.read(path).unwrap(), &Default::default())
            .unwrap();
    }
    xite.content.unwrap()
}

async fn check_blank(state: &AppState, address: &str, template: &Value) {
    let storage = XiteStorage::new(state.xite_dir(address).unwrap());
    let root = verify_chain(&storage, address, &[USERS]);
    assert_eq!(root["address"], address);
    assert!(root["signs"][address].is_string());
    assert_eq!(root["cloneable"], true);
    let home = template["address"].as_str().unwrap();
    let page = String::from_utf8(storage.read("index.html").unwrap()).unwrap();
    assert!(page.contains(&format!(r#"href="/{home}/" target="_top""#)));
    let manager = home == address;
    if manager {
        assert_eq!(root["lockr_manager"], true);
        assert!(root.get("merged_type").is_none());
        assert!(root["files"][CLONE_TEMPLATE]["sha512"].is_string());
    } else {
        assert_eq!(root["merged_type"], "EpixLockr");
        assert_ne!(root["lockr_manager"], true);
        assert_eq!(root["autodownloadoptional_default"], false);
    }
    if let Some(icon) = template["favicon"].as_str() {
        assert_eq!(root["favicon"], icon);
        assert!(root["files"][icon]["sha512"].is_string());
    }
    assert_eq!(root["includes"][USERS]["signers_required"], 1);
    assert_eq!(root["includes"][USERS], template["includes"][USERS]);
    assert!(state.xite_permissions(address).await.is_empty());
    for field in [
        "optional",
        "ignore",
        "distribution",
        "postmessage_nonce_security",
    ] {
        assert_eq!(root[field], template[field], "{field}");
    }
    for (path, file) in template["files"].as_object().unwrap() {
        // siteClone consumes the root template to create its own signed manifest.
        if !manager && path == CLONE_TEMPLATE && !storage.exists(path) {
            assert!(root["files"].get(path).is_none());
            continue;
        }
        assert_eq!(root["files"][path]["sha512"], file["sha512"], "{path}");
        assert_eq!(
            XiteStorage::hash_bytes(&storage.read(path).unwrap()),
            file["sha512"],
            "{path}"
        );
    }

    let users = read_json(&storage, USERS);
    assert_eq!(users["address"], address);
    assert_eq!(users["inner_path"], USERS);
    if publisher::requires_owner(&root, USERS) {
        assert_eq!(users["epix_publisher"], root["epix_publisher"]);
        assert!(users["signs"][address].is_string());
    } else {
        // A clone of a legacy starter retains its ordinary include policy.
        let account = publisher::classical_owner(&root).unwrap();
        assert!(users["signs"][&account].is_string());
    }
    let rules = read_json(&storage, "data-default/users/content.json-default");
    assert_eq!(users["user_contents"], rules["user_contents"]);
    assert_eq!(
        users["user_contents"]["cert_signers"]["xid.epix"],
        json!(["chain"])
    );
    let catalog = read_json(&storage, CATALOG);
    assert_eq!(catalog, read_json(&storage, "data-default/catalog.json"));
    assert!(catalog.get("access").is_none());
    assert_eq!(catalog["name"], "");
    assert!(catalog.get("links").is_none());
    for key in ["files", "approved", "dismissed", "blocked"] {
        assert_eq!(catalog[key], json!([]), "{key}");
    }
    // Check both the disk and the signed optional map. An evicted file can
    // still have a declaration even if its bytes were never copied.
    assert_eq!(root["files_optional"].as_object().unwrap().len(), 1);
    assert_eq!(
        root["files_optional"][MARKER]["sha512"],
        XiteStorage::hash_bytes(&storage.read(MARKER).unwrap())
    );
    for path in storage.list_files().unwrap() {
        if path.starts_with("data/") {
            assert!(
                [USERS, CATALOG, MARKER].contains(&path.as_str()),
                "unexpected {path}"
            );
        }
    }
}

async fn clone_lockr(state: &Arc<AppState>, source: &str) -> String {
    let wrapper = WsSession::new_wrapper(state.clone(), Some(source.to_owned()));
    let result = CommandRegistry::with_defaults()
        .dispatch(
            &wrapper,
            "siteClone",
            &json!({"address": source}),
            WRAPPER_ID_BASE,
        )
        .await
        .unwrap();
    let address = result["address"].as_str().unwrap();
    assert_ne!(address, source);
    assert!(!Address::parse(address).unwrap().is_account());
    assert!(state.xite_owned(address).await);
    assert!(state.xite_privatekey(address).await.is_some());
    assert_eq!(state.content(address).await.unwrap()["cloned_from"], source);
    address.to_owned()
}

async fn populate(state: &Arc<AppState>, address: &str, object: &str) {
    let page = WsSession::new(state.clone(), Some(address.to_owned()));
    let commands = CommandRegistry::with_defaults();
    let author = state.test_support_link_identity("lockrclone").await;
    state.identity_select(address, Some(&author)).await.unwrap();
    let user_data = "data/users/lockrclone.epix/data.json";
    let child = "data/users/lockrclone.epix/content.json";
    let data = json!({"version":1, "xid":"lockrclone.epix","lockr":address,"messages":[]});
    let content = json!([
        user_data,
        STANDARD.encode(serde_json::to_vec(&data).unwrap())
    ]);
    assert_eq!(
        commands
            .dispatch(&page, "fileWrite", &content, 1)
            .await
            .unwrap(),
        "ok"
    );
    let sign = json!({"inner_path": child, "privatekey": null});
    assert_eq!(
        commands
            .dispatch(&page, "siteSign", &sign, 2)
            .await
            .unwrap(),
        "ok"
    );
    let storage = XiteStorage::new(state.xite_dir(address).unwrap());
    assert_eq!(read_json(&storage, user_data), data);
    let signed_user = read_json(&storage, child);
    assert!(signed_user["signs"][&author].is_string());
    assert_eq!(signed_user["cert_user_id"], "lockrclone@xid.epix");

    let mut catalog = read_json(&storage, CATALOG);
    catalog["name"] = json!("Alice's Lockr");
    // The clone must discard even opaque owner-only policy data.
    catalog["access"] = json!({"v": 1, "data": STANDARD.encode([0xab; 64])});
    catalog["files"] = json!([{
        "id": FILE_ID, "size": CHUNK.len(), "created": 1700000000000_i64,
        "name": "sample.bin", "type": "application/octet-stream"
    }]);
    catalog["comments"] = json!(false);
    catalog["approved"] = json!(["a".repeat(64)]);
    catalog["dismissed"] = json!(["b".repeat(64)]);
    catalog["blocked"] = json!([author]);
    let raw = serde_json::to_vec(&catalog).unwrap();
    for (path, data) in [(object, CHUNK), (CATALOG, raw.as_slice())] {
        let params = json!([path, STANDARD.encode(data)]);
        assert_eq!(
            commands
                .dispatch(&page, "fileWrite", &params, 2)
                .await
                .unwrap(),
            "ok"
        );
    }
    let sign = json!({"inner_path":"content.json", "privatekey":"stored", "keep_missing":true});
    assert_eq!(
        commands
            .dispatch(&page, "siteSign", &sign, 3)
            .await
            .unwrap(),
        "ok"
    );
    let signed = verify_chain(&storage, address, &[USERS]);
    let mut xite = Xite::new(Address::parse(address.to_owned()).unwrap(), storage.clone());
    assert!(xite.load_content().unwrap());
    let signer = epix_content::verify::XidIdentity {
        address: author,
        active: true,
        revoked_at_time: 0,
    };
    let linked = epix_content::verify::XidMap::from([("lockrclone.epix".into(), vec![signer])]);
    xite.verify_child_content(child, &storage.read(child).unwrap(), &linked)
        .unwrap();
    assert_eq!(
        signed["files_optional"][object]["sha512"],
        XiteStorage::hash_bytes(CHUNK)
    );
    assert_eq!(
        signed["files"][CATALOG]["sha512"],
        XiteStorage::hash_bytes(&raw)
    );
}

#[tokio::main]
async fn main() {
    let bundle = env::args_os().nth(1).unwrap();
    let state = AppState::with_data_dir("clone-test", env::current_dir().unwrap().join("profile"));
    let imported = state.import_bundle(Path::new(&bundle)).await.unwrap();
    assert_eq!(imported.len(), 1);
    let source = &imported[0];
    assert!(state.xite_privatekey(source).await.is_none());
    let template = state.content(source).await.unwrap();
    check_blank(&state, source, &template).await;
    let first = clone_lockr(&state, source).await;
    check_blank(&state, &first, &template).await;
    let object = format!("data/objects/{FILE_ID}/0.bin");
    populate(&state, &first, &object).await;
    let second = clone_lockr(&state, &first).await;
    assert_ne!(&second, source);
    check_blank(&state, &second, &template).await;
    assert_eq!(state.read_file(&first, &object).await.unwrap(), CHUNK);
    state.add_permission(source, "Merger:EpixLockr").await;
    let spaces = state.merger_list(source, false).await.unwrap();
    assert_eq!(
        spaces,
        json!({ (first): "EpixLockr", (second): "EpixLockr" })
    );
    println!("Two siteClone generations preserved signed rules and reset files, xID documents and moderation.");
}
