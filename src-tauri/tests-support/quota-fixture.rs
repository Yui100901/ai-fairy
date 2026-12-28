// Synthetic App Server for automated desktop-only discovery and RPC tests.
use std::{
    env, fs,
    io::{self, BufRead, Write},
};
fn main() {
    let a = env::args().skip(1).collect::<Vec<_>>();
    let dir = env::current_exe().unwrap().parent().unwrap().to_owned();
    match a[0].as_str() {
        "--version" => return println!("codex-cli 1.2.3"),
        "--help" if dir.ends_with("legacy") => return println!("Commands: old"),
        "--help" => return println!("Commands:\n  app-server   Start a local server"),
        _ => assert_eq!(a, ["app-server", "--listen", "stdio://"]),
    }
    let mut trace = fs::OpenOptions::new()
        .append(true)
        .create(true)
        .open(dir.join("trace"))
        .unwrap();
    let mode = fs::read_to_string(dir.join("mode")).unwrap_or_default();
    for line in io::stdin().lock().lines() {
        let line = line.unwrap();
        let method = line
            .split("\"method\":\"")
            .nth(1)
            .unwrap()
            .split('"')
            .next()
            .unwrap();
        writeln!(trace, "{method}").unwrap();
        let reply = match method {
            "initialize" => r#"{"id":1,"result":{"userAgent":"fixture"}}"#,
            "initialized" => continue,
            "account/read" => {
                assert!(line.contains("\"refreshToken\":false"));
                match mode.as_str() {
                    "out" => r#"{"id":2,"result":{"account":null}}"#,
                    "api" => r#"{"id":2,"result":{"account":{"type":"apiKey"}}}"#,
                    _ => {
                        r#"{"id":2,"result":{"userId":"id1","account":{"type":"chatgpt","planType":"plus"}}}"#
                    }
                }
            }
            "account/rateLimits/read" => match mode.as_str() {
                "network" => r#"{"id":3,"error":{"message":"network error"}}"#,
                "denied" => r#"{"id":3,"error":{"code":403}}"#,
                "invalid" => r#"{"id":3,"result":{"rateLimits":{"primary":{}}}}"#,
                _ => {
                    r#"{"id":3,"result":{"rateLimitsByLimitId":{"codex":{"primary":{"usedPercent":100,"windowDurationMins":10080},"secondary":{"usedPercent":21,"windowDurationMins":300,"resetsAt":1800000000}}}}}"#
                }
            },
            _ => panic!("unexpected method"),
        };
        if method == "account/rateLimits/read" && mode == "events" {
            println!("{}", r#"{"method":"account/updated","params":{"authMode":"chatgpt","reason":"workspaceRoutingReady"}}"#);
        }
        println!("{reply}");
        if method == "account/rateLimits/read" {
            if mode == "events" {
                for event in ["account/rateLimits/updated", "account/updated", "account/rateLimits/updated"] {
                    println!("{{\"method\":\"{event}\",\"params\":{{\"private\":true}}}}");
                }
            }
            if mode == "disconnect" { return; }
        }
        io::stdout().flush().unwrap();
    }
}
