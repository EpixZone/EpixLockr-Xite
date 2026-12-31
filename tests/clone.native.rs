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
const PUBLIC_PAGE: &str = "data/public/Sample Files/content.json";
const PUBLIC_FILE: &str = "data/public/Sample Files/test file.bin";
const OPTIONAL: &str = "^[^/]+$";
const PART: usize = 1024 * 1024;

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

// Use one ordinary page session. The node binds staging receipts to the
// connection that issued fileWrite, even when both pages have the same owner.
struct Owner {
    page: WsSession,
    commands: CommandRegistry,
}

impl Owner {
    async fn call(&self, name: &str, params: Value) -> Value {
        self.commands
            .dispatch(&self.page, name, &params, 1)
            .await
            .unwrap_or_else(|error| panic!("{name} failed: {error}"))
    }

    async fn write(&self, path: &str, bytes: &[u8]) {
        let params = json!([path, STANDARD.encode(bytes)]);
        assert_eq!(self.call("fileWrite", params).await, "ok", "{path}");
    }

    async fn sign(&self, path: &str) {
        let params = json!({"inner_path": path, "privatekey": "stored", "keep_missing": true});
        assert_eq!(self.call("siteSign", params).await, "ok", "{path}");
    }

    async fn read_root(&self) -> Value {
        let raw = self.call("fileGet", json!(["content.json", false])).await;
        serde_json::from_str(raw.as_str().unwrap()).unwrap()
    }

    async fn read_page(&self) -> Value {
        let params = json!({"inner_path": PUBLIC_PAGE, "required": false, "max_bytes": 8 << 20});
        self.call("fileGet", params).await
    }

    // Match ObjectStore.prepare. The parent delegates an empty folder
    // before the first upload, without granting authority over subfolders.
    async fn prepare(&self, address: &str) {
        let mut root = self.read_root().await;
        assert_eq!(root["address"], address);
        assert!(root["includes"].get(PUBLIC_PAGE).is_none());
        assert!(self.read_page().await.is_null());
        let mut rules = json!({
            "signers_required": 1, "includes_allowed": false, "files_allowed": "^$",
            "files_allowed_optional": OPTIONAL, "optional_page": true
        });
        if !root["epix_publisher"].is_null() {
            rules["hybrid_owner"] = json!(true);
        }
        root["includes"][PUBLIC_PAGE] = rules;
        let ignore = root["ignore"].as_str().unwrap();
        if !ignore.contains("^data/staging/.*$") {
            root["ignore"] = json!(format!("^data/staging/.*$|(?:{ignore})"));
        }
        self.write("content.json", &serde_json::to_vec(&root).unwrap())
            .await;
        self.sign("content.json").await;
        let draft = json!({
            "address": address, "inner_path": PUBLIC_PAGE, "optional": OPTIONAL,
            "files": {}, "files_optional": {}
        });
        self.write(PUBLIC_PAGE, &serde_json::to_vec(&draft).unwrap())
            .await;
        self.sign(PUBLIC_PAGE).await;
    }

    async fn upload(&self, storage: &XiteStorage, bytes: &[u8], digest: &str) {
        let mut parts = Vec::new();
        for (index, part) in bytes.chunks(PART).enumerate() {
            let path = format!("data/staging/{FILE_ID}/{index}.bin");
            self.write(&path, part).await;
            parts.push(path);
        }
        let params = json!({"inner_path": PUBLIC_FILE, "parts": parts, "size": bytes.len()});
        let joined = self.call("fileJoin", params).await;
        assert_eq!(joined["sha512"], digest);
        assert_eq!(joined["size"], bytes.len());
        for path in parts {
            assert_eq!(self.call("fileDelete", json!([path])).await, "ok");
            assert!(!storage.exists(&path));
        }
        assert_eq!(storage.read(PUBLIC_FILE).unwrap(), bytes);
    }

    async fn seal(&self) -> String {
        self.sign(PUBLIC_PAGE).await;
        let raw = self.read_page().await;
        let digest = XiteStorage::hash_bytes(raw.as_str().unwrap().as_bytes());
        let mut root = self.read_root().await;
        root["includes"][PUBLIC_PAGE]["page_sha512"] = json!(digest);
        self.write("content.json", &serde_json::to_vec(&root).unwrap())
            .await;
        self.sign("content.json").await;
        digest
    }

    async fn check_ranges(&self, bytes: &[u8], digest: &str) {
        let request = json!({"inner_path": PUBLIC_PAGE});
        assert_eq!(self.call("fileNeed", request).await, "ok");
        let info = self
            .call("optionalFileInfo", json!({"inner_path": PUBLIC_FILE}))
            .await;
        assert_eq!(info["inner_path"], PUBLIC_FILE);
        assert_eq!(info["size"], bytes.len());
        assert_eq!(info["sha512"], digest);
        assert_eq!(info["is_downloaded"], true);
        // A single verified read crosses the boundary of the former staging parts.
        let mut range = json!({
            "inner_path": PUBLIC_FILE, "offset": PART - 3, "length": 8,
            "sha512": digest, "mirror": true
        });
        let expected = STANDARD.encode(&bytes[PART - 3..PART + 5]);
        assert_eq!(self.call("fileReadRange", range.clone()).await, expected);
        range.as_object_mut().unwrap().remove("mirror");
        range["local_only"] = json!(true);
        assert_eq!(self.call("fileReadRange", range.clone()).await, expected);
        range["sha512"] = json!("0".repeat(64));
        assert!(self
            .commands
            .dispatch(&self.page, "fileReadRange", &range, 2)
            .await
            .is_err());
    }
}

async fn named_upload(state: &Arc<AppState>, address: &str) {
    let storage = XiteStorage::new(state.xite_dir(address).unwrap());
    let owner = Owner {
        page: WsSession::new_wrapper(state.clone(), Some(address.to_owned())),
        commands: CommandRegistry::with_defaults(),
    };
    owner.prepare(address).await;
    verify_chain(&storage, address, &[USERS, PUBLIC_PAGE]);
    let empty = read_json(&storage, PUBLIC_PAGE);
    assert_eq!(empty["optional"], OPTIONAL);
    assert!(empty["files_optional"]
        .as_object()
        .is_none_or(|entries| entries.is_empty()));

    let mut bytes = vec![0x42; PART];
    bytes.extend_from_slice(CHUNK);
    let digest = XiteStorage::hash_bytes(&bytes);
    owner.upload(&storage, &bytes, &digest).await;
    let pin = owner.seal().await;
    let root = verify_chain(&storage, address, &[USERS, PUBLIC_PAGE]);
    assert_eq!(root["includes"][PUBLIC_PAGE]["page_sha512"], pin);
    assert_eq!(
        XiteStorage::hash_bytes(&storage.read(PUBLIC_PAGE).unwrap()),
        pin
    );
    assert!(root["files"].get(PUBLIC_FILE).is_none());
    assert!(root["files_optional"].get(PUBLIC_FILE).is_none());
    let child = read_json(&storage, PUBLIC_PAGE);
    assert_eq!(child["files_optional"]["test file.bin"]["sha512"], digest);
    assert_eq!(child["files_optional"].as_object().unwrap().len(), 1);
    owner.check_ranges(&bytes, &digest).await;
    assert_eq!(storage.read(PUBLIC_FILE).unwrap(), bytes);

    let target = "data/public/Sample Files/renamed.bin";
    let copy = json!({
        "inner_path": target, "parts": [PUBLIC_FILE],
        "size": bytes.len(), "sha512": digest
    });
    assert_eq!(owner.call("fileJoin", copy).await["sha512"], digest);
    assert_eq!(owner.call("fileDelete", json!([PUBLIC_FILE])).await, "ok");
    let new_pin = owner.seal().await;
    assert_ne!(new_pin, pin);
    let root = verify_chain(&storage, address, &[USERS, PUBLIC_PAGE]);
    assert_eq!(root["includes"][PUBLIC_PAGE]["page_sha512"], new_pin);
    let child = read_json(&storage, PUBLIC_PAGE);
    assert_eq!(child["files_optional"]["renamed.bin"]["sha512"], digest);
    assert_eq!(child["files_optional"].as_object().unwrap().len(), 1);
    assert!(!storage.exists(PUBLIC_FILE));
    assert_eq!(storage.read(target).unwrap(), bytes);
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
        json!({ (first): "EpixLockr", (second.clone()): "EpixLockr" })
    );
    named_upload(&state, &second).await;
    println!("Signed a named public file and verified a range across its upload parts.");
    println!("Two siteClone generations preserved signed rules and reset files, xID documents and moderation.");
}
