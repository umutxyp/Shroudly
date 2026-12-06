//! Memory the allocator holds on to after the window is gone, given back to
//! the system: the window is closed whenever nobody uses it (main.js
//! releaseWindow), and Shroudly then lives on in the background for hours.

pub fn memory() {
    #[cfg(target_os = "macos")]
    {
        extern "C" { fn malloc_zone_pressure_relief(zone: *mut std::ffi::c_void, goal: usize) -> usize; }
        // SAFETY: a null zone means every zone; asks malloc to return free pages.
        unsafe { malloc_zone_pressure_relief(std::ptr::null_mut(), 0); }
    }
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    {
        extern "C" { fn malloc_trim(pad: usize) -> i32; }
        // SAFETY: glibc's own call, returning free heap memory to the system.
        unsafe { malloc_trim(0); }
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::System::Memory::{GetProcessHeap, HeapCompact};
        // SAFETY: the process heap of this process; compacting it frees what it can.
        unsafe { HeapCompact(GetProcessHeap(), 0); }
    }
}
