//! One disposable worker, one in-memory utterance. "Online" in sherpa's C
//! API refers to incremental local feature extraction. No service is involved.
use super::{package, Fault};
use libloading::{library_filename, Library};
use std::{
    ffi::{c_char, c_void, CStr, CString},
    path::Path,
};

const RATE: usize = 16_000;
const VERSION: &[u8] = b"2.0.4";
type Handle = *const c_void;
type Str = *const c_char;

// Layout of SherpaOnnxOnlineRecognizerConfig in the exact pinned wheels.
// https://github.com/k2-fsa/sherpa-onnx/blob/v2.0.4/sherpa-onnx/c-api/c-api.h
// Groups of unused pointer-only substructures are kept as arrays. Recheck
// the layout against the wheel's C header before changing runtime versions.
#[repr(C)]
struct Config {
    rate: i32,
    features: i32,
    transducer_and_paraformer: [Str; 5],
    zipformer_ctc: Str,
    tokens: Str,
    threads: i32,
    provider: Str,
    debug: i32,
    model_type: Str,
    modeling_unit: Str,
    bpe_vocab: Str,
    tokens_buf: Str,
    tokens_len: i32,
    other_ctc: [Str; 3],
    decoder: Str,
    max_paths: i32,
    endpoint: i32,
    thresholds: [f32; 3],
    hotwords: Str,
    hotwords_score: f32,
    graph: Str,
    max_active: i32,
    fsts: Str,
    fars: Str,
    penalty: f32,
    hotwords_buf: Str,
    hotwords_len: i32,
    homophone_replacer: [Str; 3],
}

#[cfg(target_pointer_width = "64")]
const _: () = {
    assert!(std::mem::size_of::<Config>() == 280);
    assert!(std::mem::offset_of!(Config, zipformer_ctc) == 48);
    assert!(std::mem::offset_of!(Config, tokens) == 56);
    assert!(std::mem::offset_of!(Config, threads) == 64);
    assert!(std::mem::offset_of!(Config, provider) == 72);
    assert!(std::mem::offset_of!(Config, decoder) == 152);
};

fn path(root: &Path, name: &str) -> Result<CString, Fault> {
    CString::new(root.join(name).to_str().ok_or(Fault::Invalid)?).map_err(|_| Fault::Invalid)
}

fn transcript(payload: &[u8]) -> Result<String, Fault> {
    #[derive(serde::Deserialize)]
    struct ResultText {
        text: String,
    }
    let result: ResultText = serde_json::from_slice(payload).map_err(|_| Fault::Invalid)?;
    Ok(result.text.trim().to_owned())
}

pub(super) fn recognize(root: &Path, pcm: &[i16]) -> Result<String, Fault> {
    if pcm.is_empty() || pcm.len() > RATE * 60 {
        return Err(Fault::Invalid);
    }
    // The production worker runs inside this directory. Keep model paths
    // relative there so parent directories need not be ANSI on Windows.
    let model = path(root, "model.int8.onnx")?;
    let tokens = path(root, "tokens.txt")?;
    package::verify(root)?;
    let api = root
        .canonicalize()
        .map_err(|_| Fault::Missing)?
        .join(library_filename("sherpa-onnx-c-api"));
    // SAFETY: the built-in catalog only supports the checked 64-bit ABI.
    // The API library and its sole private dependency have both just been
    // verified. Linux/macOS resolve the latter via $ORIGIN/@loader_path.
    let lib = unsafe {
        #[cfg(windows)]
        {
            use libloading::os::windows::{
                Library as WindowsLibrary, LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR,
                LOAD_LIBRARY_SEARCH_SYSTEM32,
            };
            WindowsLibrary::load_with_flags(
                api,
                LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32,
            )
            .map(Library::from)
        }
        #[cfg(not(windows))]
        Library::new(api)
    }
    .map_err(|_| Fault::Unsupported)?;

    let mut samples = Vec::with_capacity(pcm.len() + RATE);
    samples.extend(pcm.iter().map(|&s| f32::from(s) / 32768.0));
    // Drain the streaming model's look-ahead at the end of an utterance.
    samples.resize(pcm.len() + RATE, 0.);
    // SAFETY: resolve all pinned C symbols before acquiring any handles.
    // All config fields accept zero or null by default. The library, path
    // strings and sample buffer outlive all calls. Each non-null native
    // object is released with the corresponding API before library unload.
    unsafe {
        macro_rules! sym {
            ($name:literal,$sig:ty) => {
                lib.get::<$sig>(concat!("SherpaOnnx", $name, "\0").as_bytes())
                    .map_err(|_| Fault::Unsupported)?
            };
        }
        let version = sym!("GetVersionStr", unsafe extern "C" fn() -> Str)();
        if version.is_null() || CStr::from_ptr(version).to_bytes() != VERSION {
            return Err(Fault::Unsupported);
        }
        let create = sym!(
            "CreateOnlineRecognizer",
            unsafe extern "C" fn(*const Config) -> Handle
        );
        let stream = sym!("CreateOnlineStream", unsafe extern "C" fn(Handle) -> Handle);
        let accept = sym!(
            "OnlineStreamAcceptWaveform",
            unsafe extern "C" fn(Handle, i32, *const f32, i32)
        );
        let finish = sym!("OnlineStreamInputFinished", unsafe extern "C" fn(Handle));
        let ready = sym!(
            "IsOnlineStreamReady",
            unsafe extern "C" fn(Handle, Handle) -> i32
        );
        let decode = sym!("DecodeOnlineStream", unsafe extern "C" fn(Handle, Handle));
        let result = sym!(
            "GetOnlineStreamResultAsJson",
            unsafe extern "C" fn(Handle, Handle) -> Str
        );
        let free = sym!("DestroyOnlineStreamResultJson", unsafe extern "C" fn(Str));
        let close = sym!("DestroyOnlineStream", unsafe extern "C" fn(Handle));
        let release = sym!("DestroyOnlineRecognizer", unsafe extern "C" fn(Handle));

        let mut config: Config = std::mem::zeroed();
        config.rate = RATE as i32;
        config.features = 80;
        config.zipformer_ctc = model.as_ptr();
        config.tokens = tokens.as_ptr();
        config.threads = 2;
        config.provider = c"cpu".as_ptr();
        config.decoder = c"greedy_search".as_ptr();

        let recognizer = create(&config);
        if recognizer.is_null() {
            return Err(Fault::Failed);
        }
        let utterance = stream(recognizer);
        if utterance.is_null() {
            release(recognizer);
            return Err(Fault::Failed);
        }
        accept(
            utterance,
            config.rate,
            samples.as_ptr(),
            samples.len() as i32,
        );
        finish(utterance);
        let mut passes = 0;
        while ready(recognizer, utterance) == 1 && passes < 2048 {
            decode(recognizer, utterance);
            passes += 1;
        }
        let text = if passes >= 2048 {
            Err(Fault::Timeout)
        } else {
            let json = result(recognizer, utterance);
            if json.is_null() {
                Err(Fault::Failed)
            } else {
                let parsed = transcript(CStr::from_ptr(json).to_bytes());
                free(json);
                parsed
            }
        };
        close(utterance);
        release(recognizer);
        text
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn malformed_or_oversized_audio_never_loads_the_engine() {
        let root = tempfile::tempdir().unwrap();
        assert_eq!(recognize(root.path(), &[]), Err(Fault::Invalid));
        assert_eq!(
            recognize(root.path(), &vec![0; RATE * 60 + 1]),
            Err(Fault::Invalid)
        );
        assert!(recognize(root.path(), &[0; 100]).is_err());
        assert_eq!(root.path().read_dir().unwrap().count(), 0);
    }

    #[test]
    fn discard_native_metadata_and_distinguish_silence_from_errors() {
        assert_eq!(
            transcript(r#"{"text":" 早上好 ","tokens":[1]}"#.as_bytes()).unwrap(),
            "早上好"
        );
        assert_eq!(transcript(br#"{"text":""}"#).unwrap(), "");
        assert_eq!(transcript(br#"{"error":"x"}"#), Err(Fault::Invalid));
        assert_eq!(transcript(br#"{"text":12}"#), Err(Fault::Invalid));
    }

    #[test]
    fn runtime_and_abi_versions_match() {
        if let Some(info) = package::info() {
            assert_eq!(info.version.as_bytes(), VERSION);
        }
    }
}
