//! Provider API keys. Keys live in the operating system's credential store
//! (macOS Keychain, Windows Credential Manager, Linux Secret Service). When no
//! store is available the key is kept in memory for this session only and the
//! author is told so. A key is never returned to the webview, written to a
//! project, exported or logged; callers only learn whether one is saved.
use std::collections::HashMap;
use std::sync::Mutex;

const SERVICE: &str = "app.noveleditor.desktop";

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Persistence { Keychain, Session }

pub trait SecretStore: Send + Sync {
    fn contains(&self, account: &str) -> bool;
    fn get(&self, account: &str) -> Option<String>;
    fn set(&self, account: &str, secret: &str) -> Result<(), ()>;
    fn delete(&self, account: &str);
    fn persistent(&self) -> bool;
}

/// In-memory store: the session fallback and the store used by tests.
#[derive(Default)]
pub struct MemoryStore { secrets: Mutex<HashMap<String, String>> }
impl SecretStore for MemoryStore {
    fn contains(&self, account: &str) -> bool { self.secrets.lock().is_ok_and(|s|s.contains_key(account)) }
    fn get(&self, account: &str) -> Option<String> { self.secrets.lock().ok()?.get(account).cloned() }
    fn set(&self, account: &str, secret: &str) -> Result<(), ()> {
        self.secrets.lock().map_err(|_| ())?.insert(account.into(), secret.into()); Ok(())
    }
    fn delete(&self, account: &str) { if let Ok(mut s) = self.secrets.lock() { s.remove(account); } }
    fn persistent(&self) -> bool { false }
}

/// The operating system credential store.
pub struct KeychainStore;
impl KeychainStore {
    pub fn available() -> bool { keyring::Entry::store_status().is_ok() }
    fn entry(account: &str) -> Option<keyring::Entry> { keyring::Entry::new(SERVICE, account).ok() }
}
impl SecretStore for KeychainStore {
    fn contains(&self, account: &str) -> bool {
        // On macOS, status uses only attributes and never shows an unlock UI.
        #[cfg(target_os="macos")]
        {
            use security_framework::item::{ItemSearchOptions,ItemClass};
            ItemSearchOptions::new().class(ItemClass::generic_password())
                .service(SERVICE).account(account).load_attributes(true).load_data(false)
                .skip_authenticated_items(true).search().is_ok_and(|items|!items.is_empty())
        }
        #[cfg(not(target_os="macos"))]
        { Self::entry(account).is_some_and(|entry|entry.get_password().is_ok()) }
    }
    fn get(&self, account: &str) -> Option<String> { Self::entry(account)?.get_password().ok() }
    fn set(&self, account: &str, secret: &str) -> Result<(), ()> {
        Self::entry(account).ok_or(())?.set_password(secret).map_err(|_| ())
    }
    fn delete(&self, account: &str) { if let Some(e) = Self::entry(account) { let _ = e.delete_credential(); } }
    fn persistent(&self) -> bool { true }
}

pub struct Credentials {
    store: Option<Box<dyn SecretStore>>,
    session: MemoryStore,
    retrieval: Mutex<()>,
}

impl Credentials {
    /// Uses the OS store when present. `NOVEL_EDITOR_CREDENTIAL_STORE=memory`
    /// forces session-only storage (tests and CI never touch a real keychain).
    pub fn from_environment() -> Self {
        let memory_only = std::env::var("NOVEL_EDITOR_CREDENTIAL_STORE").is_ok_and(|v| v == "memory");
        let store: Option<Box<dyn SecretStore>> = if !memory_only && KeychainStore::available() { Some(Box::new(KeychainStore)) } else { None };
        Credentials { store, session: MemoryStore::default(), retrieval:Mutex::new(()) }
    }
    pub fn with_store(store: Option<Box<dyn SecretStore>>) -> Self { Credentials { store, session: MemoryStore::default(), retrieval:Mutex::new(()) } }

    fn account(provider_id: &str) -> String { format!("provider:{provider_id}") }

    /// Save a key. Returns where it went. An empty key clears it.
    pub fn save(&self, provider_id: &str, key: &str) -> Result<Persistence, ()> {
        let account = Self::account(provider_id);
        if key.is_empty() { self.forget(provider_id); return Ok(Persistence::Session); }
        let _retrieval=self.retrieval.lock().map_err(|_|())?;
        if let Some(store) = &self.store {
            if store.set(&account, key).is_ok() { self.session.set(&account,key)?; return Ok(Persistence::Keychain); }
        }
        self.session.set(&account, key)?; Ok(Persistence::Session)
    }
    pub fn forget(&self, provider_id: &str) {
        let _retrieval=self.retrieval.lock().unwrap_or_else(|e|e.into_inner());
        let account = Self::account(provider_id);
        self.session.delete(&account);
        if let Some(store) = &self.store { store.delete(&account); }
    }
    /// The key for a provider. OpenAI also honours the legacy launch variable.
    pub fn key(&self, provider_id: &str) -> Option<String> {
        let account = Self::account(provider_id);
        let _retrieval=self.retrieval.lock().ok()?;
        self.session.get(&account)
            .or_else(|| self.store.as_ref().and_then(|s| s.get(&account)).inspect(|key|{let _=self.session.set(&account,key);}))
            .or_else(|| (provider_id == "openai").then(|| std::env::var("OPENAI_API_KEY").ok()).flatten())
            .filter(|k| !k.trim().is_empty())
    }
    pub fn has_key(&self, provider_id: &str) -> bool {
        let account=Self::account(provider_id);
        self.session.contains(&account)||self.store.as_ref().is_some_and(|s|s.contains(&account))||
            provider_id=="openai"&&std::env::var("OPENAI_API_KEY").is_ok_and(|s|!s.trim().is_empty())
    }
    pub fn keychain_available(&self) -> bool { self.store.as_ref().is_some_and(|s| s.persistent()) }
}
