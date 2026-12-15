use std::{fs::File, io, mem::size_of, os::windows::io::AsRawHandle};
use windows_sys::Win32::Storage::FileSystem::{
    BY_HANDLE_FILE_INFORMATION, FILE_BASIC_INFO, FileBasicInfo, GetFileInformationByHandle,
    GetFileInformationByHandleEx,
};

/// File index, size, last write and metadata change times for the same open file.
pub(super) fn file_info(file: &File) -> io::Result<(u64, u64, i64, i64)> {
    let handle = file.as_raw_handle();
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    let mut basic = FILE_BASIC_INFO::default();
    // SAFETY: file owns the handle throughout both calls. Each output buffer
    // has the layout and size required by its corresponding Win32 API.
    unsafe {
        if GetFileInformationByHandle(handle, &raw mut info) == 0
            || GetFileInformationByHandleEx(
                handle,
                FileBasicInfo,
                (&raw mut basic).cast(),
                size_of::<FILE_BASIC_INFO>() as u32,
            ) == 0
        {
            return Err(io::Error::last_os_error());
        }
    }
    let combine = |hi: u32, lo: u32| (u64::from(hi) << 32) | u64::from(lo);
    Ok((
        combine(info.nFileIndexHigh, info.nFileIndexLow),
        combine(info.nFileSizeHigh, info.nFileSizeLow),
        basic.LastWriteTime,
        basic.ChangeTime,
    ))
}
