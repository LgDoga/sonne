fn main() {
    let target = std::env::var("TARGET")
        .expect("Cargo must provide TARGET to the Tauri build script");
    println!("cargo:rustc-env=SONNE_TARGET_TRIPLE={target}");
    tauri_build::build()
}
