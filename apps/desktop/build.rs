use std::{env, fs, path::PathBuf};
fn main() {
    let png = include_bytes!("../web/public/squirrel-logo-hex-128.png");
    println!("cargo:rerun-if-changed=../web/public/squirrel-logo-hex-128.png");
    // A single PNG-backed 128px icon, embedded unchanged.
    let mut ico = vec![0, 0, 1, 0, 1, 0, 128, 128, 0, 0, 1, 0, 32, 0];
    ico.extend((png.len() as u32).to_le_bytes());
    ico.extend(22u32.to_le_bytes());
    ico.extend(png);
    let path = PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("squirrel.ico");
    fs::write(&path, ico).unwrap();
    winresource::WindowsResource::new()
        .set_icon(path.to_str().unwrap())
        .set("ProductName", "Squirrel")
        .set("FileDescription", "Squirrel Desktop")
        .set("CompanyName", "LeafyPaw")
        .compile()
        .expect("Windows SDK resource compiler required");
}
