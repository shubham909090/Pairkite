use crate::*;
use std::io::{BufRead, Read, Write};
const GUIDE: &str = include_str!("../../skills/pairkite/SKILL.md");
fn protocol() -> V {
    serde_json::from_str(include_str!("../bin/protocol.json")).unwrap()
}
fn batch(args: &[&str]) -> Result<V> {
    let mut r = json!({"op":"batch"});
    if args
        .first()
        .is_some_and(|s| s.trim_start().starts_with('['))
    {
        r["steps"] = serde_json::from_str(args[0])?;
        if args.len() > 1 {
            ensure!(args.len() == 3 && args[1] == "--wait-for");
            r["waitFor"] = json!(args[2]);
        }
    } else {
        let mut steps = vec![];
        let mut tokens = args.iter().copied();
        while let Some(op) = tokens.next() {
            ensure!(steps.len() < 12, "Maximum 12 steps");
            let mut take = || tokens.next().context("Missing batch argument");
            let step = match op {
                "focus" | "restore" | "minimize" => {
                    json!({"op":"window","action":op,"windowId":take()?})
                }
                "press" => json!({"op":"press","windowId":take()?,"key":take()?}),
                "click" | "right-click" => {
                    json!({"op":if op=="click"{"click"}else{"rightClick"},"ref":take()?})
                }
                "set-value" => json!({"op":"setValue","ref":take()?,"text":take()?}),
                "scroll" => {
                    json!({"op":"scroll","ref":take()?,"direction":take()?,"amount":take()?.parse::<u32>()?})
                }
                "windows" => json!({"op":"windows"}),
                "snapshot" | "find" | "wait-for" => {
                    let mut s = json!({"op":"snapshot","windowId":take()?});
                    if op == "find" {
                        s["query"] = json!(take()?)
                    }
                    if op == "wait-for" {
                        r["waitFor"] = json!(take()?)
                    }
                    s
                }
                _ => bail!("Unsupported batch step"),
            };
            steps.push(step);
        }
        r["steps"] = json!(steps);
    }
    engine::validate_batch(&r)?;
    Ok(json!({"kind":"engine","request":r}))
}
#[test]
fn shorthand() -> Result<()> {
    let a = batch(&[
        "focus", "w-1", "press", "w-1", "ctrl+l", "find", "w-1", "Address",
    ])?;
    assert_eq!(a["request"]["steps"][2]["query"], "Address");
    let b = batch(&[
        "set-value",
        "@abc:e1",
        "--literal click",
        "wait-for",
        "w-1",
        "Ready",
    ])?;
    assert_eq!(b["request"]["steps"][0]["text"], "--literal click");
    assert_eq!(b["request"]["waitFor"], "Ready");
    assert!(batch(&["focus", "w-1", "press", "w-1"]).is_err());
    assert!(batch(&["windows", "focus", "w-1"]).is_err());
    assert!(batch(&["click", "@abc:e1", "press", "w-1", "invalid"]).is_err());
    assert!(batch(&["focus", "w-1"].repeat(13)).is_err());
    Ok(())
}
fn parse(args: &[String]) -> Result<V> {
    let (cmd, rest) = args.split_first().context("Missing command")?;
    let mut a = Vec::new();
    let mut r = json!({});
    let mut it = rest.iter();
    let mut options = matches!(cmd.as_str(), "windows" | "snapshot" | "click" | "set-value");
    while let Some(arg) = it.next() {
        if options && arg == "--" {
            options = false;
            continue;
        }
        if options && arg.starts_with("--") {
            let (key, v) = arg[2..]
                .split_once('=')
                .map_or((&arg[2..], None), |(k, v)| (k, Some(v)));
            let allowed = match cmd.as_str() {
                "windows" => "app title group",
                "snapshot" => "app title interactive query role deep visual-fallback",
                _ => "verify expect interactive query role",
            };
            ensure!(
                allowed.split_whitespace().any(|k| k == key),
                "Invalid option"
            );
            if key == "visual-fallback" {
                ensure!(v.is_none());
                r["visualFallback"] = json!(true);
                r["savePhoto"] = json!(true);
                continue;
            }
            r[key] = if matches!(key, "group" | "interactive" | "verify" | "deep") {
                ensure!(v.is_none());
                json!(true)
            } else {
                json!(
                    v.or_else(|| it.next().map(String::as_str))
                        .context("Missing value")?
                )
            };
        } else {
            a.push(arg.as_str());
            if cmd == "set-value" {
                options = false
            }
        }
    }
    let get = |i: usize| a.get(i).copied().context("Missing argument");
    let op = match cmd.as_str() {
        "local" => {
            let action = get(0)?;
            if matches!(action, "start" | "stop") {
                ensure!(a.len() == 1);
                return Ok(json!({"kind":"device","action":action}));
            }
            ensure!(!matches!(action, "local" | "history"));
            return Ok(json!({"kind":"device","action":"run","command":parse(rest)?}));
        }
        "history" => {
            return Ok(
                json!({"kind":"history","offset":a.first().unwrap_or(&"0").parse::<u64>()?}),
            );
        }
        "session" => return Ok(json!({"kind":"session"})),
        "wait" => return Ok(json!({"kind":"session","waitMs":25000})),
        "status" | "windows" => cmd,
        "snapshot" => {
            if a.len() > 1 {
                r["windowIds"] = json!(a)
            } else if a.len() == 1 {
                r["windowId"] = json!(a[0])
            } else {
                ensure!(r.get("app").or(r.get("title")).is_some())
            }
            cmd
        }
        "click" | "right-click" | "set-value" | "scroll" => {
            r["ref"] = json!(get(0)?);
            match cmd.as_str() {
                "set-value" => {
                    get(1)?;
                    r["text"] = json!(a[1..].join(" "));
                    "setValue"
                }
                "right-click" => "rightClick",
                "scroll" => {
                    r["direction"] = json!(get(1)?);
                    r["amount"] = json!(a.get(2).unwrap_or(&"3").parse::<u32>()?);
                    "scroll"
                }
                _ => "click",
            }
        }
        "terminal" | "launch" | "surface" => {
            get(0)?;
            r[match cmd.as_str() {
                "terminal" => "command",
                "surface" => "surface",
                _ => "app",
            }] = json!(a.join(" "));
            cmd
        }
        "window" => {
            r["action"] = json!(get(0)?);
            r["windowId"] = json!(get(1)?);
            cmd
        }
        "press" => {
            r["windowId"] = json!(get(0)?);
            r["key"] = json!(get(1)?);
            cmd
        }
        "batch" => return batch(&a),
        "shell" => {
            r["action"] = json!(get(0)?);
            if let Some(id) = a.get(1) {
                r["id"] = json!(id);
                r["line"] = json!(a[2..].join(" "))
            }
            cmd
        }
        "record" => {
            ensure!(matches!(get(0)?, "start" | "stop" | "status"));
            r["action"] = json!(format!("record-{}", a[0]));
            "visual"
        }
        "photo" | "clip" | "point" => {
            r["action"] = json!(cmd);
            if cmd == "photo" {
                r["savePhoto"] = json!(true)
            }
            if cmd == "clip" && !a.is_empty() {
                r["seconds"] = json!(a[0].parse::<u32>()?)
            }
            if cmd == "point" {
                r["frame"] = json!(get(0)?);
                r["x"] = json!(get(1)?.parse::<u32>()?);
                r["y"] = json!(get(2)?.parse::<u32>()?);
                if a.len() > 3 {
                    r["text"] = json!(a[3..].join(" "))
                }
            }
            "visual"
        }
        _ => bail!("Unknown command. Use --help."),
    };
    r["op"] = json!(op);
    Ok(json!({"kind":"engine","request":r}))
}
fn skill(target: &str) -> Result<()> {
    let home = dirs::home_dir().context("No home directory")?;
    let root = match target {
        "agents" => home.join(".agents"),
        "codex" | "claude" => std::env::var_os(if target == "codex" {
            "CODEX_HOME"
        } else {
            "CLAUDE_CONFIG_DIR"
        })
        .map(PathBuf::from)
        .unwrap_or_else(|| home.join(format!(".{target}"))),
        _ => bail!("Use agents, codex or claude"),
    };
    ensure!(root.is_absolute());
    let dir = root.join("skills/pairkite");
    fs::create_dir_all(&dir)?;
    let path = dir.join("SKILL.md");
    let mut temp = tempfile::NamedTempFile::new_in(&dir)?;
    temp.write_all(GUIDE.as_bytes())?;
    if let Err(e) = temp.persist_noclobber(&path) {
        ensure!(
            e.error.kind() == std::io::ErrorKind::AlreadyExists
                && path.symlink_metadata()?.is_file()
                && fs::read_to_string(&path)? == GUIDE,
            "Existing skill preserved"
        )
    }
    println!("{}", path.display());
    Ok(())
}
async fn rpc(p: &V, m: V) -> V {
    let id = &m["id"];
    let params = &m["params"];
    let err =
        |code: i32, msg: &str| json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":msg}});
    let result = match string(&m["method"]) {
        "initialize" => {
            let v = string(&params["protocolVersion"]);
            json!({"protocolVersion":if ["2025-06-18","2025-03-26","2024-11-05"].contains(&v){v}else{"2025-11-25"},"capabilities":{"tools":{"listChanged":false},"resources":{"subscribe":false,"listChanged":false}},"serverInfo":{"name":"zoop","title":"Zoop","version":VERSION},"instructions":p["instructions"]})
        }
        "ping" => json!({}),
        "resources/list" => {
            json!({"resources":[{"uri":"pairkite://guide","name":"pairkite-guide","mimeType":"text/markdown"}]})
        }
        "resources/templates/list" => json!({"resourceTemplates":[]}),
        "resources/read"
            if matches!(
                string(&params["uri"]),
                "pairkite://guide" | "windowharbor://guide"
            ) =>
        {
            json!({"contents":[{"uri":params["uri"],"mimeType":"text/markdown","text":GUIDE}]})
        }
        "resources/read" => return err(-32002, "Unknown resource"),
        "tools/list" => {
            let mut tools = p["tools"].clone();
            for t in tools.as_array_mut().unwrap() {
                t.as_object_mut().unwrap().remove("template");
            }
            json!({"tools":tools})
        }
        "tools/call" => {
            let Some(tool) = p["tools"]
                .as_array()
                .unwrap()
                .iter()
                .find(|t| t["name"] == params["name"])
            else {
                return err(-32602, "Unknown tool");
            };
            let mut req = tool["template"].clone();
            let dest = if req["kind"] == "engine" {
                &mut req["request"]
            } else {
                &mut req
            };
            for k in tool["inputSchema"]["properties"]
                .as_object()
                .unwrap()
                .keys()
            {
                if let Some(v) = params["arguments"].get(k) {
                    dest[k] = v.clone()
                }
            }
            let (mut v, failed) = match ipc::call(req).await {
                Ok(v) => {
                    let failed = v["ok"] == false;
                    (v, failed)
                }
                Err(e) => (json!(e.to_string()), true),
            };
            let jpg = v.as_object_mut().and_then(|o| o.remove("jpeg"));
            let mut content = vec![
                json!({"type":"text","text":v.as_str().map(str::to_owned).unwrap_or_else(||v.to_string())}),
            ];
            if let Some(V::String(data)) = jpg {
                content.push(json!({"type":"image","mimeType":"image/jpeg","data":data}))
            }
            json!({"content":content,"isError":failed})
        }
        _ => return err(-32601, "Method not found"),
    };
    json!({"jsonrpc":"2.0","id":id,"result":result})
}
pub async fn run(args: &[String]) -> Result<()> {
    let p = protocol();
    match args.first().map(String::as_str).unwrap_or("--help") {
        "--help" | "help" | "-h" => println!(
            "Zoop {VERSION}\n{}",
            string(&p["usage"]).replace("--cli ", "zoop ")
        ),
        "--version" => println!("{VERSION}"),
        "guide" => print!("{GUIDE}"),
        "skill" => {
            ensure!(args.get(1).is_some_and(|s| s == "install"));
            skill(args.get(2).map_or("agents", String::as_str))?
        }
        "mcp" | "--mcp" => {
            let mut input = std::io::stdin().lock();
            loop {
                let mut line = String::new();
                if input.by_ref().take(1048577).read_line(&mut line)? == 0 {
                    break;
                }
                ensure!(line.len() <= 1048576);
                if line.trim().is_empty() {
                    continue;
                }
                match serde_json::from_str::<V>(&line) {
                    Ok(m) if !m["id"].is_null() => println!("{}", rpc(&p, m).await),
                    Ok(_) => {}
                    Err(_) => println!(
                        "{}",
                        json!({"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"Parse error"}})
                    ),
                }
            }
        }
        "doctor" => println!(
            "{}",
            json!({"version":VERSION,"running":true,"session":ipc::call(json!({"kind":"session"})).await?})
        ),
        _ => {
            let mut v = ipc::call(parse(args)?).await?;
            if let Some(o) = v.as_object_mut() {
                o.remove("jpeg");
            }
            println!("{v:#}")
        }
    }
    Ok(())
}
#[test]
fn verbatim() {
    let r =
        parse(&["local", "set-value", "--verify", "@aaa:e1", "--abc"].map(String::from)).unwrap();
    assert_eq!(r["command"]["request"]["text"], "--abc");
    assert_eq!(r["command"]["request"]["verify"], true)
}
#[test]
fn scoped_visual_option() -> Result<()> {
    let req =
        parse(&["snapshot", "w-1", "--query", "Ready", "--visual-fallback"].map(String::from))?;
    assert_eq!(
        req["request"],
        json!({"op":"snapshot","windowId":"w-1","query":"Ready","visualFallback":true,"savePhoto":true})
    );
    assert!(parse(&["click", "@abc:e1", "--visual-fallback"].map(String::from)).is_err());
    Ok(())
}
