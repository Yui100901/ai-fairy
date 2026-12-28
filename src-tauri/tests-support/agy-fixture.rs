// No authentication, network, ACP or inference. Assert the exact argv.
use std::{env, fs, io::Write};

fn main() {
    let root = env::current_exe().unwrap().parent().unwrap().to_owned();
    let args = env::args().skip(1).collect::<Vec<_>>();
    let mut trace = fs::OpenOptions::new()
        .append(true)
        .create(true)
        .open(root.join("trace"))
        .unwrap();
    writeln!(trace, "{}", args.join(" ")).unwrap();
    let mode = fs::read_to_string(root.join("mode")).unwrap_or_default();
    match args
        .iter()
        .map(String::as_str)
        .collect::<Vec<_>>()
        .as_slice()
    {
        ["--version"] => println!("agy version 1.5.29"),
        ["--help"] if mode == "legacy" => println!("Commands:\n  acp"),
        ["--help"] => println!("Commands:\n  usage  View quota"),
        ["usage", "--json"] if mode == "out" => {
            eprintln!("Please sign in to view account usage");
            std::process::exit(1);
        }
        ["usage", "--json"] if mode == "restricted" => {
            println!("{}", r#"{"status":"ERROR","error":{"code":403}}"#);
            std::process::exit(1);
        }
        ["usage", "--json"] if mode == "invalid" => println!("not json"),
        ["usage", "--json"] if mode == "large" => {
            eprintln!("{}", "x".repeat(8193));
            std::process::exit(1);
        }
        ["usage", "--json"] => println!(
            "{}",
            r#"{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[{"name":"A","buckets":[{"id":"fast","remaining_fraction":0.17}]},{"name":"B","buckets":[{"id":"weekly","remaining_amount":0}]}]}}}"#
        ),
        _ => panic!("unexpected operation"),
    }
}
