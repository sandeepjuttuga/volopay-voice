//! Windows keyboard and mouse hooks, written directly against the Win32 API.
//! rdev's hook also translates every key into text (ToUnicodeEx), which can break dead keys
//! and stop seeing keys in some windows; this one only reads the key code.

use std::sync::{mpsc, OnceLock};
use windows_sys::Win32::Foundation::{LPARAM, LRESULT, WPARAM};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CallNextHookEx, DispatchMessageW, GetMessageW, SetWindowsHookExW, TranslateMessage, KBDLLHOOKSTRUCT, MSG, MSLLHOOKSTRUCT,
    WH_KEYBOARD_LL, WH_MOUSE_LL, WM_KEYDOWN, WM_KEYUP, WM_MBUTTONDOWN, WM_MBUTTONUP, WM_SYSKEYDOWN, WM_SYSKEYUP, WM_XBUTTONDOWN,
    WM_XBUTTONUP,
};

/// (pressed, key id, names) for every key or button we care about.
type Handler = Box<dyn Fn(bool, String, Vec<&'static str>) + Send + Sync>;

enum RawInput {
    Key { down: bool, vk: u32 },
    Mouse { down: bool, name: &'static str },
}

static SENDER: OnceLock<mpsc::Sender<RawInput>> = OnceLock::new();

const LLKHF_INJECTED: u32 = 0x10;
const LLMHF_INJECTED: u32 = 0x01;

/// What a virtual-key code counts as. Empty means "ignore".
pub fn vk_names(vk: u32) -> Vec<&'static str> {
    let letters = ["A", "B", "C", "D", "E", "F", "G", "H", "I", "J", "K", "L", "M", "N", "O", "P", "Q", "R", "S", "T", "U", "V", "W", "X", "Y", "Z"];
    let digits = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"];
    let fkeys = ["F1", "F2", "F3", "F4", "F5", "F6", "F7", "F8", "F9", "F10", "F11", "F12"];
    match vk {
        0xA2 => vec!["Ctrl", "LeftCtrl"],
        0xA3 => vec!["Ctrl", "RightCtrl"],
        0x11 => vec!["Ctrl", "LeftCtrl"],
        0xA0 | 0xA1 | 0x10 => vec!["Shift"],
        0xA4 | 0x12 => vec!["Alt", "LeftAlt"],
        0xA5 => vec!["Alt", "RightAlt"],
        0x5B | 0x5C => vec!["Win"],
        0x20 => vec!["Space"],
        0x1B => vec!["Esc"],
        0x09 => vec!["Tab"],
        0x0D => vec!["Enter"],
        0x08 => vec!["Backspace"],
        0x2E => vec!["Delete"],
        0x14 => vec!["CapsLock"],
        0xC0 => vec!["`"],
        0x2D => vec!["Insert"],
        0x24 => vec!["Home"],
        0x23 => vec!["End"],
        0x21 => vec!["PageUp"],
        0x22 => vec!["PageDown"],
        0x25 => vec!["Left"],
        0x26 => vec!["Up"],
        0x27 => vec!["Right"],
        0x28 => vec!["Down"],
        0x2C => vec!["PrintScreen"],
        0x91 => vec!["ScrollLock"],
        0x13 => vec!["Pause"],
        0x70..=0x7B => vec![fkeys[(vk - 0x70) as usize]],
        0x30..=0x39 => vec![digits[(vk - 0x30) as usize]],
        0x41..=0x5A => vec![letters[(vk - 0x41) as usize]],
        0xBC => vec![","],
        0xBE => vec!["."],
        0xBF => vec!["/"],
        0xBA => vec![";"],
        0xDE => vec!["'"],
        0xDB => vec!["["],
        0xDD => vec!["]"],
        0xDC => vec!["\\"],
        0xBD => vec!["-"],
        0xBB => vec!["="],
        _ => vec![],
    }
}

unsafe extern "system" fn keyboard_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code >= 0 {
        let k = &*(lparam as *const KBDLLHOOKSTRUCT);
        if k.flags & LLKHF_INJECTED == 0 {
            let down = match wparam as u32 {
                WM_KEYDOWN | WM_SYSKEYDOWN => Some(true),
                WM_KEYUP | WM_SYSKEYUP => Some(false),
                _ => None,
            };
            if let Some(down) = down {
                if !vk_names(k.vkCode).is_empty() {
                    if let Some(tx) = SENDER.get() {
                        let _ = tx.send(RawInput::Key { down, vk: k.vkCode });
                    }
                }
            }
        }
    }
    CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam)
}

unsafe extern "system" fn mouse_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code >= 0 {
        let m = &*(lparam as *const MSLLHOOKSTRUCT);
        if m.flags & LLMHF_INJECTED == 0 {
            let ev = match wparam as u32 {
                WM_MBUTTONDOWN => Some((true, "MiddleClick")),
                WM_MBUTTONUP => Some((false, "MiddleClick")),
                WM_XBUTTONDOWN | WM_XBUTTONUP => {
                    let which = (m.mouseData >> 16) & 0xFFFF;
                    let name: &'static str = if which == 1 { "Mouse4" } else { "Mouse5" };
                    Some((wparam as u32 == WM_XBUTTONDOWN, name))
                }
                _ => None,
            };
            if let Some((down, name)) = ev {
                if let Some(tx) = SENDER.get() {
                    let _ = tx.send(RawInput::Mouse { down, name });
                }
            }
        }
    }
    CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam)
}

/// Installs the hooks and runs the message loop on this thread. Returns only on failure.
pub fn listen(handler: Handler) -> Result<(), String> {
    let (tx, rx) = mpsc::channel::<RawInput>();
    if SENDER.set(tx).is_err() {
        return Err("the keyboard listener was started twice".into());
    }

    // Process events off the hook thread so the callback returns instantly.
    std::thread::Builder::new()
        .name("hook-dispatch".into())
        .spawn(move || {
            for input in rx {
                match input {
                    RawInput::Key { down, vk } => {
                        let names = vk_names(vk);
                        if !names.is_empty() {
                            handler(down, format!("vk{vk}"), names);
                        }
                    }
                    RawInput::Mouse { down, name } => {
                        handler(down, format!("btn-{name}"), vec![name]);
                    }
                }
            }
        })
        .map_err(|e| format!("failed to spawn hook-dispatch thread: {e}"))?;

    unsafe {
        let module = GetModuleHandleW(std::ptr::null());
        let kb = SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard_proc), module, 0);
        if kb.is_null() {
            return Err(format!("keyboard hook failed (error {})", std::io::Error::last_os_error()));
        }
        let ms = SetWindowsHookExW(WH_MOUSE_LL, Some(mouse_proc), module, 0);
        if ms.is_null() {
            return Err(format!("mouse hook failed (error {})", std::io::Error::last_os_error()));
        }
        let mut msg: MSG = std::mem::zeroed();
        while GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) > 0 {
            TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }
    Err("the keyboard listener stopped".into())
}

/// Presses and releases an unassigned key (0xE8) so Windows doesn't open Start when Win goes up.
pub fn tap_unassigned_key() {
    let key = |flags| INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: 0xE8, wScan: 0, dwFlags: flags, time: 0, dwExtraInfo: 0 } },
    };
    let inputs = [key(0), key(KEYEVENTF_KEYUP)];
    unsafe {
        SendInput(inputs.len() as u32, inputs.as_ptr(), std::mem::size_of::<INPUT>() as i32);
    }
}
