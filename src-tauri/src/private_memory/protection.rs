use super::{LOCKED, STORAGE};
use aes_gcm::{
    aead::{Aead, Payload},
    Aes256Gcm, KeyInit,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use serde::{de::DeserializeOwned, Serialize};

pub(super) trait Keyring: Send + Sync {
    fn put(&self, id: &str, secret: &str) -> bool;
    fn read(&self, id: &str) -> Option<String>;
    fn remove(&self, id: &str);
}

#[derive(Default)]
pub(super) struct System(pub(super) crate::credentials::Partition);

impl Keyring for System {
    fn put(&self, id: &str, secret: &str) -> bool {
        crate::credentials::put("memory", &self.0.account(id), secret)
    }
    fn read(&self, id: &str) -> Option<String> {
        crate::credentials::read("memory", &self.0.account(id))
    }
    fn remove(&self, id: &str) {
        crate::credentials::remove("memory", &self.0.account(id))
    }
}

pub(super) struct Cipher(Aes256Gcm);
impl Cipher {
    pub(super) fn create(vault: &dyn Keyring, id: &str) -> Result<Self, String> {
        let mut bytes = [0u8; 32];
        getrandom::fill(&mut bytes).map_err(|_| STORAGE)?;
        if !vault.put(id, &URL_SAFE_NO_PAD.encode(bytes)) {
            return Err(LOCKED.into());
        }
        Ok(Self(Aes256Gcm::new(&bytes.into())))
    }

    pub(super) fn read(vault: &dyn Keyring, id: &str) -> Result<Self, String> {
        let key = vault.read(id).ok_or(LOCKED)?;
        let bytes = URL_SAFE_NO_PAD.decode(key).map_err(|_| LOCKED)?;
        Ok(Self(Aes256Gcm::new_from_slice(&bytes).map_err(|_| LOCKED)?))
    }

    pub(super) fn seal(&self, aad: &str, value: &impl Serialize) -> Result<Vec<u8>, String> {
        let mut nonce = [0u8; 12];
        getrandom::fill(&mut nonce).map_err(|_| STORAGE)?;
        let json = serde_json::to_vec(value).map_err(|_| STORAGE)?;
        let body = self
            .0
            .encrypt(
                &nonce.into(),
                Payload {
                    aad: aad.as_bytes(),
                    msg: &json,
                },
            )
            .map_err(|_| STORAGE)?;
        let mut record = nonce.to_vec();
        record.extend_from_slice(&body);
        Ok(record)
    }

    pub(super) fn open<T: DeserializeOwned>(&self, aad: &str, record: &[u8]) -> Result<T, String> {
        let (nonce, body) = record.split_first_chunk::<12>().ok_or(STORAGE)?;
        let json = self
            .0
            .decrypt(
                &(*nonce).into(),
                Payload {
                    aad: aad.as_bytes(),
                    msg: body,
                },
            )
            .map_err(|_| STORAGE)?;
        serde_json::from_slice(&json).map_err(|_| STORAGE.into())
    }
}
