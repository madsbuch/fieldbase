// Thin shim — all the work lives in lib.rs so mobile targets can share it.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    fieldbase_desktop_lib::run()
}
