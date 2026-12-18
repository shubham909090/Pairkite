// Listed repairs are fixed in the binary and take no helper arguments.
// An approved admin command runs once, exactly as the owner saw it, and leaves no elevated shell.
use anyhow::{Result, ensure};
use serde_json::{Value as V, json};
use tokio::process::Command;
pub const TIMEOUT_S: u64 = 300;
const OUTPUT_MAX: usize = 16000;
pub fn known(id: &str) -> bool {
    matches!(
        id,
        "flush-dns" | "start-printing" | "stop-printing" | "restart-printing" | "check-disk"
    )
}
use crate::validation::HIDDEN;
pub use crate::validation::valid_admin_command as valid_command;
/// Printable output only, newest part kept when long.
pub fn clean_output(s: &str) -> String {
    let text: Vec<char> = HIDDEN
        .replace_all(&s.replace("\r\n", "\n").replace('\r', "\n"), "")
        .chars()
        .collect();
    if text.len() > OUTPUT_MAX {
        format!(
            "…{}",
            text[text.len() - OUTPUT_MAX..].iter().collect::<String>()
        )
    } else {
        text.into_iter().collect()
    }
}
pub async fn run(id: &str) -> Result<()> {
    ensure!(known(id));
    let recipes: serde_json::Value =
        serde_json::from_str(include_str!("../../src/shared/repairs.json"))?;
    let recipe = &recipes[id];
    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut c = Command::new("/usr/bin/osascript");
        let script = recipe["darwin"].as_str().unwrap();
        c.current_dir("/").arg("-e").arg(format!(r#"do shell script "{script}" with prompt "Zoop requests one approved action ({id})." with administrator privileges"#));
        c
    };
    #[cfg(windows)]
    let mut cmd = {
        let mut c = Command::new(r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe");
        let file = recipe["win32"][0].as_str().unwrap();
        let args = recipe["win32"][1].as_str().unwrap();
        c.current_dir(r"C:\Windows\System32").creation_flags(0x08000000).args(["-NoLogo","-NoProfile","-NonInteractive","-Command",
            &format!(r"$ErrorActionPreference='Stop'; $p=Start-Process -FilePath 'C:\Windows\System32\{file}' -ArgumentList '{args}' -WorkingDirectory 'C:\Windows\System32' -Verb RunAs -PassThru -Wait; exit $p.ExitCode")]);
        c
    };
    let status = tokio::time::timeout(
        std::time::Duration::from_secs(300),
        cmd.kill_on_drop(true)
            .stdin(std::process::Stdio::null())
            .status(),
    )
    .await??;
    ensure!(status.success(), "Repair unavailable or cancelled");
    Ok(())
}

// macOS: the command is argv, never spliced into AppleScript. Output goes to a private temp file.
// Same wrapper as src/main/repair.ts: the command gets its own process group, which is killed at the limit.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn mac_args(command: &str) -> Vec<String> {
    let wrapper = format!(
        r#"o=$(/usr/bin/mktemp) || exit 1
/usr/bin/perl -e 'my $t=shift; my $p=fork; defined $p or exit 1; if(!$p){{ setpgrp(0,0); exec @ARGV; exit 127 }} $SIG{{ALRM}}=sub{{ kill "KILL", -$p; waitpid($p,0); print "\n[Zoop stopped it after $t s]\n"; exit 124 }}; alarm $t; waitpid($p,0); exit($? & 127 ? 128+($? & 127) : $? >> 8)' {TIMEOUT_S} /bin/sh -c "$1" </dev/null >"$o" 2>&1
c=$?
/usr/bin/perl -e 'open(F,"<",shift) or exit; seek(F,-65536,2) or seek(F,0,0); local $/; $_=<F>; s/^[\x80-\xBF]+//; print' "$o"
/bin/rm -f "$o"
printf '\n%s' "$c""#
    );
    let mut args = vec![];
    for line in [
        "on run argv",
        r#"return do shell script "/bin/sh -c " & quoted form of (item 1 of argv) & " zoop " & quoted form of (item 2 of argv) with prompt "Zoop: approve the administrator command shown in the Zoop window." with administrator privileges without altering line endings"#,
        "end run",
    ] {
        args.extend(["-e".to_string(), line.to_string()]);
    }
    args.extend([wrapper, command.to_string()]);
    args
}
/// PowerShell single-quoted literal. It may span lines. All four single-quote characters are doubled.
pub fn ps_quote(s: &str) -> String {
    let mut out = String::from("'");
    for c in s.chars() {
        if matches!(c, '\'' | '\u{2018}' | '\u{2019}' | '\u{201A}' | '\u{201B}') {
            out.push(c);
        }
        out.push(c);
    }
    out.push('\'');
    out
}
const POWERSHELL: &str = r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe";
/// Windows: same plan as src/main/repair.ts. The approved command runs in its own PowerShell
/// process, its whole tree is ended at the limit, and results go to a folder this user created.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn windows_script(command: &str, dir: &str) -> String {
    use base64::Engine;
    let ps = ps_quote(POWERSHELL);
    let inner = [
        "$ErrorActionPreference='Stop'".to_string(),
        format!("$o={}", ps_quote(dir)),
        format!(
            "$c={}",
            ps_quote(&format!(
                "[Console]::OutputEncoding=[Text.Encoding]::UTF8; $ProgressPreference='SilentlyContinue'\n{command}"
            ))
        ),
        "$e=[Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($c))".into(),
        format!(
            "$p=Start-Process -FilePath {ps} -ArgumentList '-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-OutputFormat','Text','-EncodedCommand',$e -RedirectStandardOutput (Join-Path $o 'out.txt') -RedirectStandardError (Join-Path $o 'err.txt') -NoNewWindow -PassThru"
        ),
        "$null=$p.Handle".into(),
        format!(
            "if($p.WaitForExit({})){{ $p.WaitForExit(); $x=[string]$p.ExitCode }} else {{ & taskkill.exe /T /F /PID $p.Id *> $null; $x='timeout' }}",
            TIMEOUT_S * 1000
        ),
        "[IO.File]::WriteAllText((Join-Path $o 'code.txt'),$x)".into(),
    ]
    .join("\n");
    let utf16: Vec<u8> = inner.encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
    [
        "$ErrorActionPreference='Stop'".to_string(),
        format!(
            "try {{ $p=Start-Process -FilePath {ps} -ArgumentList '-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand','{}' -Verb RunAs -WindowStyle Hidden -PassThru }} catch {{ exit 2 }}",
            base64::engine::general_purpose::STANDARD.encode(utf16)
        ),
        "$null=$p.Handle".into(),
        format!(
            "if(-not $p.WaitForExit({})){{ exit 3 }}",
            (TIMEOUT_S + 60) * 1000
        ),
        "exit 0".into(),
    ]
    .join("; ")
}
fn unconfirmed(note: &str) -> V {
    json!({"result":"unconfirmed","note":note})
}
/// Same as plainErrors in src/main/repair.ts: Windows PowerShell 5.1 writes the error stream of a
/// redirected -EncodedCommand as CLIXML whatever -OutputFormat says. Keep only each record's text.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn plain_errors(text: &str) -> String {
    let Some(at) = text.find("#< CLIXML") else {
        return text.to_string();
    };
    static RECORD: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(r#"<S S="[A-Za-z]+">([\s\S]*?)</S>"#).unwrap()
    });
    static ESCAPE: std::sync::LazyLock<regex::Regex> =
        std::sync::LazyLock::new(|| regex::Regex::new(r"_x([0-9A-Fa-f]{4})_").unwrap());
    let mut out = text[..at].to_string();
    for m in RECORD.captures_iter(&text[at..]) {
        let xml = m[1]
            .replace("&lt;", "<")
            .replace("&gt;", ">")
            .replace("&quot;", "\"")
            .replace("&apos;", "'")
            .replace("&amp;", "&");
        out.push_str(&ESCAPE.replace_all(&xml, |c: &regex::Captures| {
            u32::from_str_radix(&c[1], 16)
                .ok()
                .and_then(char::from_u32)
                .map(String::from)
                .unwrap_or_default()
        }));
    }
    out
}
#[cfg_attr(not(windows), allow(dead_code))]
fn read_tail(path: &std::path::Path) -> String {
    let text = std::fs::read_to_string(path).unwrap_or_default();
    let chars: Vec<char> = text.chars().collect();
    chars[chars.len().saturating_sub(65536)..].iter().collect()
}
/// Runs once. Never retries. Cancelling the OS prompt runs nothing.
pub async fn run_command(command: &str) -> Result<V> {
    ensure!(valid_command(command), "Invalid command");
    let wait = std::time::Duration::from_secs(TIMEOUT_S + 90);
    #[cfg(target_os = "macos")]
    {
        let out = tokio::time::timeout(
            wait,
            Command::new("/usr/bin/osascript")
                .current_dir("/")
                .args(mac_args(command))
                .stdin(std::process::Stdio::null())
                .kill_on_drop(true)
                .output(),
        )
        .await;
        let Ok(Ok(out)) = out else {
            return Ok(unconfirmed("Not confirmed."));
        };
        if !out.status.success() {
            let cancelled = String::from_utf8_lossy(&out.stderr).contains("-128");
            return Ok(unconfirmed(if cancelled {
                "The owner cancelled the system prompt. Nothing ran."
            } else {
                "Not confirmed."
            }));
        }
        let text = String::from_utf8_lossy(&out.stdout);
        let text = text.strip_suffix('\n').unwrap_or(&text);
        let Some((output, tail)) = text.rsplit_once('\n') else {
            return Ok(unconfirmed("No result returned."));
        };
        let Ok(code) = tail.parse::<u32>() else {
            return Ok(unconfirmed("No result returned."));
        };
        return Ok(json!({"result":"done","exitCode":code,"output":output}));
    }
    #[cfg(windows)]
    {
        let dir = tempfile::Builder::new().prefix("zoop-admin-").tempdir()?;
        let status = tokio::time::timeout(
            wait,
            Command::new(POWERSHELL)
                .current_dir(r"C:\Windows\System32")
                .creation_flags(0x08000000)
                .args([
                    "-NoLogo",
                    "-NoProfile",
                    "-NonInteractive",
                    "-Command",
                    &windows_script(command, &dir.path().to_string_lossy()),
                ])
                .stdin(std::process::Stdio::null())
                .kill_on_drop(true)
                .status(),
        )
        .await;
        let code = match status {
            Ok(Ok(s)) => s.code(),
            _ => None,
        };
        let Ok(exit) = std::fs::read_to_string(dir.path().join("code.txt")) else {
            return Ok(unconfirmed(match code {
                Some(2) => "The owner cancelled the system prompt. Nothing ran.",
                Some(3) => "No result after 360 s. It may still be running.",
                _ => "Not confirmed.",
            }));
        };
        let (out, err) = (
            read_tail(&dir.path().join("out.txt")),
            plain_errors(&read_tail(&dir.path().join("err.txt")))
                .trim_end()
                .to_string(),
        );
        let joiner = if !out.is_empty() && !err.is_empty() {
            "\n"
        } else {
            ""
        };
        let output = format!("{out}{joiner}{err}");
        let exit = exit.trim();
        if exit == "timeout" {
            return Ok(
                json!({"result":"done","exitCode":124,"output":format!("{output}\n[Zoop stopped it after {TIMEOUT_S} s]")}),
            );
        }
        let numeric = !exit.is_empty()
            && exit.len() <= 11
            && exit
                .trim_start_matches('-')
                .bytes()
                .all(|b| b.is_ascii_digit())
            && exit != "-";
        return Ok(match exit.parse::<i64>() {
            Ok(code) if numeric => json!({"result":"done","exitCode":code,"output":output}),
            _ => unconfirmed("No result returned."),
        });
    }
    #[allow(unreachable_code)]
    Ok(unconfirmed("Unsupported system."))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn command_rules_match_the_shared_typescript_rules() {
        for bad in [
            "",
            " ",
            "a\u{0}b",
            "echo \u{1b}[2J",
            "echo \u{202E}gnp.exe",
            "a\r\nb",
        ] {
            assert!(!valid_command(bad), "{bad:?}");
        }
        assert!(!valid_command(&"x".repeat(4001)));
        assert!(valid_command(
            "Get-Service Spooler\n\t& sc.exe query spooler"
        ));
        assert_eq!(clean_output("line\r\n\u{1b}[31mred"), "line\n[31mred");
        assert_eq!(clean_output(&"y".repeat(20000)).chars().count(), 16001);
    }
    #[test]
    fn the_windows_script_carries_the_command_only_as_base64() {
        let script = windows_script("Remove-Item 'C:\\x' ; exit 4", "C:\\Users\\o'k\\zoop");
        assert!(
            !script.contains("Remove-Item")
                && script.contains("-Verb RunAs")
                && script.contains("exit 2")
        );
        assert_eq!(
            plain_errors(
                "#< CLIXML\r\n<Objs Version=\"1.1.0.1\"><S S=\"Error\">oops &lt;a&gt; &amp;lt;_x000D__x000A_</S><S S=\"Error\">line 2 _x005F_x000D_</S></Objs>"
            ),
            "oops <a> &lt;\r\nline 2 _x000D_"
        );
        assert_eq!(ps_quote("a'b\u{2019}c"), "'a''b\u{2019}\u{2019}c'");
        // The longest allowed command stays under the Windows command-line limit.
        let worst = windows_script(
            &"\u{2019}".repeat(4000),
            r"C:\Users\someone\AppData\Local\Temp\zoop-admin-abcdef",
        );
        assert!(worst.encode_utf16().count() < 32000, "{}", worst.len());
    }
}
