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
    for s in r["steps"].as_array_mut().context("Missing steps")? {
        if s["op"] == "press" {
            let mut key = string(&s["key"]).to_ascii_lowercase();
            if key == "enter" || key.ends_with("+enter") {
                key.truncate(key.len() - 5);
                key.push_str("return");
            }
            s["key"] = json!(key);
        } else if s["op"] == "scroll" && s.get("amount").is_none() {
            s["amount"] = json!(3);
        }
    }
    validation::validate_batch(&r)?;
    Ok(json!({"kind":"engine","request":r}))
}
#[test]
fn shorthand() -> Result<()> {
    assert_eq!(
        batch(&["press", "w-1", "Ctrl+Enter"])?["request"]["steps"][0]["key"],
        "ctrl+return"
    );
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
fn with_worker(mut req: V, name: Option<&str>) -> Result<V> {
    if req["kind"] == "engine" && req["request"].get("agent").is_none() {
        let env = std::env::var("ZOOP_AGENT").ok();
        if let Some(agent) = name.or(env.as_deref()) {
            ensure!(!agent.is_empty(), "Expected agent name");
            req["request"]["agent"] = json!(agent);
        }
    }
    Ok(req)
}
fn parse(args: &[String]) -> Result<V> {
    if args.first().is_some_and(|x| x == "--agent") {
        let name = args.get(1).context("Expected agent name")?;
        let req = parse_command(&args[2..])?;
        ensure!(
            req["kind"] != "device",
            "Use local --agent NAME before a local command."
        );
        return with_worker(req, Some(name));
    }
    with_worker(parse_command(args)?, None)
}
fn parse_command(args: &[String]) -> Result<V> {
    let (cmd, rest) = args.split_first().context("Missing command")?;
    if cmd == "team" {
        let mut args = rest.iter();
        let team = args.next().map_or("status", String::as_str);
        let mut r = json!({"op":"team","team":team,"resources":[]});
        while let Some(k) = args.next() {
            match k.as_str() {
                "--wait" => {
                    r["waitMs"] = json!(args.next().context("Missing wait")?.parse::<u64>()?)
                }
                "--task" => r["task"] = json!(args.next().context("Missing task")?),
                _ => r["resources"].as_array_mut().unwrap().push(json!(k)),
            }
        }
        return Ok(json!({"kind":"engine","request":r}));
    }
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
    let valid = match cmd.as_str() {
        "wait" | "session" | "status" | "windows" => a.is_empty(),
        "photo" => a.len() <= 1,
        "history" | "clip" => a.len() <= 1,
        "click" | "right-click" | "record" | "surface" => a.len() == 1,
        "window" if a.first() == Some(&"quit") => {
            a.len() == 3 && !a[2].starts_with("--") && !a[2].trim().is_empty()
        }
        "window" | "press" => a.len() == 2 && !a.iter().any(|arg| arg.starts_with("--")),
        "scroll" => (2..=3).contains(&a.len()),
        "snapshot" => {
            a.len() <= 5
                && (a.is_empty() != (r.get("app").is_none() && r.get("title").is_none()))
                && (a.len() < 2 || r.get("visualFallback").is_none())
        }
        "shell" => match get(0)? {
            "open" => a.len() == 1,
            "line" => a.len() >= 3,
            "close" | "interrupt" | "read" => a.len() == 2,
            _ => false,
        },
        _ => true,
    };
    ensure!(valid, "Invalid arguments. Use --help.");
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
                    ensure!(
                        matches!(get(1)?, "down" | "up" | "left" | "right"),
                        "Invalid direction"
                    );
                    r["direction"] = json!(get(1)?);
                    let amount = a.get(2).unwrap_or(&"3").parse::<u32>()?;
                    ensure!((1..=30).contains(&amount), "Invalid scroll amount");
                    r["amount"] = json!(amount);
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
            if a[0] == "quit" {
                r["expectedApp"] = json!(a[2]);
            }
            r["windowId"] = json!(get(1)?);
            cmd
        }
        "press" => {
            r["windowId"] = json!(get(0)?);
            ensure!(
                !validation::quit_shortcut(&get(1)?.to_ascii_lowercase()),
                "Use window quit with the exact app name. Never force."
            );
            r["key"] = json!(get(1)?);
            cmd
        }
        "batch" => return batch(&a),
        "shell" => {
            r["action"] = json!(get(0)?);
            r["line"] = json!("");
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
                r["savePhoto"] = json!(true);
                if let Some(id) = a.first() {
                    ensure!(
                        id.strip_prefix("w-")
                            .is_some_and(|s| (1..=20).contains(&s.len())
                                && s.bytes().all(|b| b.is_ascii_digit())),
                        "Invalid photo target"
                    );
                    r["windowId"] = json!(id);
                }
            }
            if cmd == "clip" {
                r["savePhoto"] = json!(false);
            }
            if cmd == "clip" && !a.is_empty() {
                let seconds = a[0].parse::<u32>()?;
                ensure!((1..=15).contains(&seconds), "Clip must be 1 to 15 seconds");
                r["seconds"] = json!(seconds)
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
            let args = &params["arguments"];
            let schema = &tool["inputSchema"];
            if params.get("arguments").is_some() && !args.is_object()
                || schema["required"]
                    .as_array()
                    .is_some_and(|fields| fields.iter().any(|k| args.get(string(k)).is_none()))
                || args.as_object().is_some_and(|a| {
                    a.iter().any(
                        |(key, v)| match string(&schema["properties"][key]["type"]) {
                            "string" => !v.is_string(),
                            "integer" => !v.is_i64(),
                            "boolean" => !v.is_boolean(),
                            "array" => !v.is_array(),
                            "number" => !v.is_number(),
                            _ => schema["properties"].get(key).is_none(),
                        },
                    )
                })
            {
                return err(-32602, "Invalid tool arguments");
            }
            if params["name"] == "remote_window"
                && args["action"] == "quit"
                && string(&args["expectedApp"]).trim().is_empty()
            {
                return err(-32602, "Quit requires the exact listed app name");
            }
            let team = params["name"] == "remote_session" && args.get("team").is_some();
            let mut req = if team {
                json!({"kind":"engine","request":{"op":"team"}})
            } else {
                tool["template"].clone()
            };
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
                if params["name"] == "remote_session" && !team && k != "waitMs" {
                    continue;
                }
                if let Some(v) = params["arguments"].get(k) {
                    dest[k] = v.clone()
                }
            }
            let Ok(mut req) = with_worker(req, None) else {
                return err(-32602, "Invalid agent name");
            };
            static WORKER: std::sync::LazyLock<String> = std::sync::LazyLock::new(|| {
                format!("mcp-{}", &uuid::Uuid::new_v4().simple().to_string()[..12])
            });
            if req["kind"] == "engine" && req["request"].get("agent").is_none() {
                req["request"]["agent"] = json!(&*WORKER);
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
    if args.first().is_some_and(|v| {
        matches!(
            v.as_str(),
            "--version" | "guide" | "doctor" | "--help" | "-h" | "help"
        )
    }) {
        ensure!(args.len() == 1, "Unexpected argument");
    }
    match args.first().map(String::as_str).unwrap_or("--help") {
        "--help" | "help" | "-h" => println!(
            "Zoop {VERSION}\n{}",
            string(&p["usage"]).replace("--cli ", "zoop ")
        ),
        "--version" => println!("{VERSION}"),
        "guide" => print!("{GUIDE}"),
        "skill" => {
            ensure!(args.len() <= 3, "Unexpected argument");
            ensure!(args.get(1).is_some_and(|s| s == "install"));
            skill(args.get(2).map_or("agents", String::as_str))?
        }
        "mcp" | "--mcp" => {
            ensure!(args.len() == 1, "Unexpected argument");
            // A long claim wait must not prevent another caller on the same
            // stdio connection from releasing its window. Bound queued lines
            // and active calls, and drain responses by JSON-RPC id on EOF.
            let (tx, mut rx) = tokio::sync::mpsc::channel(4);
            let reader = std::thread::spawn(move || -> Result<()> {
                let mut input = std::io::stdin().lock();
                loop {
                    let mut line = String::new();
                    if input.by_ref().take(1048577).read_line(&mut line)? == 0 {
                        break;
                    }
                    ensure!(line.len() <= 1048576);
                    if !line.trim().is_empty() && tx.blocking_send(line).is_err() {
                        break;
                    }
                }
                Ok(())
            });
            let protocol = std::sync::Arc::new(p);
            let mut pending = tokio::task::JoinSet::new();
            loop {
                tokio::select! {
                    Some(reply)=pending.join_next(), if !pending.is_empty()=>println!("{}",reply?),
                    line=rx.recv(), if pending.len()<16=>{
                        let Some(line)=line else {break};
                        match serde_json::from_str::<V>(&line){
                            Ok(m) if !m["id"].is_null()=>{
                                let p=protocol.clone();
                                pending.spawn(async move{rpc(&p,m).await});
                            }
                            Ok(_)=>{}
                            Err(_)=>println!("{}",json!({"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"Parse error"}})),
                        }
                    }
                }
            }
            while let Some(reply) = pending.join_next().await {
                println!("{}", reply?)
            }
            reader
                .join()
                .map_err(|_| anyhow::anyhow!("MCP input failed"))??;
        }
        "doctor" => match ipc::call(json!({"kind":"session"})).await {
            Ok(session) => println!(
                "{}",
                json!({"version":VERSION,"running":true,"session":session})
            ),
            Err(e) => {
                println!(
                    "{}",
                    json!({"version":VERSION,"running":false,"reason":e.to_string(),"next":"Open Zoop or select PAIRKITE_PROFILE."})
                );
                return Err(e);
            }
        },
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
