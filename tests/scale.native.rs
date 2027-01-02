//! Run explicitly with scale.native.py in an isolated offline profile.
use epix_core::Address;
use epix_ui::{
    state::{is_optional_page, AppState},
    CommandRegistry, WsSession,
};
use epix_xite::{Xite, XiteStorage};
use serde_json::{json, Value};
use std::{env, fs, time::Instant};

const FOLDERS: usize = 1;
const FILES: usize = 100_001;
const OPTIONAL: &str = "^[^/]+$";
const MANIFEST_LIMIT: usize = 8 << 20;

fn directory(index: usize) -> String {
    format!("data/public/Folder {index:02}")
}

fn fixture(folder: usize, item: usize) -> (String, String) {
    (
        format!("Report {item:04}.txt"),
        format!("Folder {folder}, report {item}\n"),
    )
}

async fn sign_root(state: &AppState, address: &str, key: &str, root: &Value) {
    state
        .write_file(address, "content.json", &serde_json::to_vec(root).unwrap())
        .await
        .unwrap();
    state.sign_xite(address, key).await.unwrap();
}

fn write_folder(storage: &XiteStorage, folder: usize) -> String {
    let directory = directory(folder);
    let dir = storage.path(&directory).unwrap();
    fs::create_dir_all(&dir).unwrap();
    // Exercise the native signer on real objects without a hundred thousand
    // RPCs or durable writes to a disposable test profile.
    for item in 0..FILES {
        let (name, body) = fixture(folder, item);
        fs::write(dir.join(name), body).unwrap();
    }
    format!("{directory}/content.json")
}

async fn populate(
    state: &std::sync::Arc<AppState>,
    storage: &XiteStorage,
    address: &str,
    key: &str,
) {
    let mut root = state.content(address).await.unwrap();
    root["includes"] = json!({});
    root["ignore"] = json!("^data/staging/.*$");
    for folder in 0..FOLDERS {
        let path = format!("{}/content.json", directory(folder));
        root["includes"][&path] = json!({
            "signers_required": 1,
            "hybrid_owner": true,
            "includes_allowed": false,
            "files_allowed": "^$",
            "files_allowed_optional": OPTIONAL,
            "optional_page": true
        });
    }
    sign_root(state, address, key, &root).await;
    let page = WsSession::new_wrapper(state.clone(), Some(address.to_owned()));
    let commands = CommandRegistry::with_defaults();
    let mut pinned = state.content(address).await.unwrap();
    for folder in 0..FOLDERS {
        let path = write_folder(storage, folder);
        let draft = json!({
            "address": address, "inner_path": path, "optional": OPTIONAL,
            "files": {}, "files_optional": {}
        });
        state
            .write_file(address, &path, &serde_json::to_vec(&draft).unwrap())
            .await
            .unwrap();
        let parameters = json!({"inner_path": path, "privatekey": "stored", "keep_missing": true});
        assert_eq!(
            commands
                .dispatch(&page, "siteSign", &parameters, 2)
                .await
                .unwrap(),
            "ok",
            "{path}"
        );
        let digest = XiteStorage::hash_bytes(&storage.read(&path).unwrap());
        pinned["includes"][&path]["page_sha512"] = json!(digest);
        println!("Signed {}/{} files", (folder + 1) * FILES, FOLDERS * FILES);
    }
    sign_root(state, address, key, &pinned).await;
}

async fn verify_folder(
    state: &AppState,
    address: &str,
    folder: usize,
    child: &Value,
    entries: epix_xite::optional_tree::Rows,
) {
    assert_eq!(child["files"], json!({}));
    assert_eq!(child["optional"], OPTIONAL);
    assert_eq!(child["file_tree"], 1);
    assert_eq!(entries.len(), FILES);
    for item in 0..FILES {
        let (name, body) = fixture(folder, item);
        let row = &entries[&name];
        assert_eq!(row["size"], body.len());
        assert_eq!(row["sha512"], XiteStorage::hash_bytes(body.as_bytes()));
    }
    for item in [0, FILES - 1] {
        let (name, _) = fixture(folder, item);
        let path = format!("{}/{name}", directory(folder));
        let info = state.optional_file_info(address, &path).await.unwrap();
        assert_eq!(info["inner_path"], path);
        assert_eq!(info["is_downloaded"], true);
        assert_eq!(info["sha512"], entries[&name]["sha512"]);
        assert_eq!(info["size"], entries[&name]["size"]);
    }
}

#[tokio::main]
async fn main() {
    let start = Instant::now();
    let state = AppState::with_data_dir("scale-test", env::current_dir().unwrap().join("profile"));
    let (address, key) = state.create_xite().await.unwrap();
    let storage = XiteStorage::new(state.xite_dir(&address).unwrap());
    populate(&state, &storage, &address, &key).await;

    // Verify from disk independently of the signer's in-memory state.
    let mut xite = Xite::new(Address::parse(address.clone()).unwrap(), storage.clone());
    assert!(xite.load_content().unwrap());
    let root = xite.content.as_ref().unwrap();
    assert_eq!(root["includes"].as_object().unwrap().len(), FOLDERS);
    assert!(root["files"]
        .as_object()
        .unwrap()
        .keys()
        .all(|name| !name.starts_with("data/public/")));
    assert!(root["files_optional"]
        .as_object()
        .is_none_or(|files| files.is_empty()));
    let root_bytes = storage.read("content.json").unwrap().len();
    assert!(root_bytes < MANIFEST_LIMIT);
    assert_eq!(storage.list_child_manifests().unwrap().len(), FOLDERS);
    let files = storage.list_files().unwrap();
    assert_eq!(
        files
            .iter()
            .filter(|file| file.starts_with("data/public/") && file.ends_with(".txt"))
            .count(),
        FOLDERS * FILES
    );

    let mut largest = 0;
    let mut total = 0;
    for folder in 0..FOLDERS {
        let path = format!("{}/content.json", directory(folder));
        let bytes = storage.read(&path).unwrap();
        let grant = &root["includes"][&path];
        assert!(is_optional_page(root, &path));
        assert_eq!(grant["hybrid_owner"], true);
        assert_eq!(grant["page_sha512"], XiteStorage::hash_bytes(&bytes));
        assert!(bytes.len() < MANIFEST_LIMIT);
        largest = largest.max(bytes.len());
        total += bytes.len();
        let verified = xite
            .verify_child_content(&path, &bytes, &Default::default())
            .unwrap();
        assert!(verified.len() <= 16);
        let child: Value = serde_json::from_slice(&bytes).unwrap();
        let entries = epix_xite::file_tree::list(grant, &child, |name, info| {
            let path = format!("{}/{name}", directory(folder));
            let raw = storage
                .read_bounded(&path, info.size)
                .map_err(|e| e.to_string())?;
            total += raw.len();
            Ok(raw)
        })
        .unwrap();
        verify_folder(&state, &address, folder, &child, entries).await;
    }
    assert!(total > MANIFEST_LIMIT);
    println!("Verified {} files in {FOLDERS} folders. Root {root_bytes} bytes, largest child {largest} bytes, all children {total} bytes. Elapsed {:.2?}", FOLDERS * FILES, start.elapsed());
}
