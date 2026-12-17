use crate::*;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use windows_sys::Win32::System::{JobObjects::*, Threading::*};

// Called before sending any command bytes. An unavailable job denies execution.
pub fn contain(pid: u32) -> Result<OwnedHandle> {
    unsafe {
        let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        ensure!(!job.is_null(), "Job creation failed");
        let job = OwnedHandle::from_raw_handle(job);
        let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        ensure!(
            SetInformationJobObject(
                job.as_raw_handle(),
                JobObjectExtendedLimitInformation,
                (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                std::mem::size_of_val(&limits) as u32
            ) != 0,
            "Job limits unavailable"
        );
        let handle = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid);
        ensure!(!handle.is_null(), "Process unavailable");
        let handle = OwnedHandle::from_raw_handle(handle);
        ensure!(
            AssignProcessToJobObject(job.as_raw_handle(), handle.as_raw_handle()) != 0,
            "Cannot contain terminal"
        );
        Ok(job)
    }
}
fn system() -> Result<PathBuf> {
    let root = PathBuf::from(std::env::var_os("SystemRoot").context("Missing SystemRoot")?);
    ensure!(root.is_absolute());
    Ok(root.join("System32"))
}
pub fn powershell() -> Result<PathBuf> {
    Ok(system()?.join(r"WindowsPowerShell\v1.0\powershell.exe"))
}
pub fn launch(name: &str) -> Result<V> {
    let path = match name.to_lowercase().as_str() {
        "notepad" => system()?.join("notepad.exe"),
        "calculator" => system()?.join("calc.exe"),
        "paint" => system()?.join("mspaint.exe"),
        s => {
            let sub = match s {
                "google chrome" => r"Google\Chrome\Application\chrome.exe",
                "edge" | "microsoft edge" => r"Microsoft\Edge\Application\msedge.exe",
                "firefox" => r"Mozilla Firefox\firefox.exe",
                _ => bail!("Unknown installed app"),
            };
            let mut paths: Vec<_> = ["ProgramFiles", "ProgramFiles(x86)"]
                .iter()
                .filter_map(std::env::var_os)
                .map(PathBuf::from)
                .filter(|p| p.is_absolute())
                .map(|p| p.join(sub))
                .filter(|p| p.is_file())
                .collect();
            ensure!(paths.len() == 1, "No unique installed application");
            paths.remove(0)
        }
    };
    std::process::Command::new(path)
        .env_clear()
        .envs(engine::environment())
        .spawn()?;
    Ok(json!({"ok":true,"app":name}))
}

pub fn keyboard_target(pid: u32, wid: usize) -> Result<bool> {
    use ::windows::Win32::{
        System::Com::{
            CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx,
            CoUninitialize,
        },
        UI::{
            Accessibility::{CUIAutomation, IUIAutomation},
            WindowsAndMessaging::{GetClassNameW, GetForegroundWindow, GetWindowThreadProcessId},
        },
    };
    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) {
            unsafe { CoUninitialize() }
        }
    }
    unsafe {
        CoInitializeEx(None, COINIT_MULTITHREADED).ok()?;
        let _com = Apartment;
        let ui: IUIAutomation = CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER)?;
        let focused = ui.GetFocusedElement()?;
        if focused.CurrentIsPassword()?.as_bool() || focused.CurrentProcessId()? as u32 != pid {
            return Ok(false);
        }
        let hwnd = GetForegroundWindow();
        let mut actual = 0;
        let mut name = [0; 256];
        let n = GetClassNameW(hwnd, &mut name);
        Ok(n > 0
            && String::from_utf16_lossy(&name[..n as usize]) != "#32770"
            && hwnd.0 as usize == wid
            && GetWindowThreadProcessId(hwnd, Some(&mut actual)) != 0
            && actual == pid)
    }
}
