mod db;
mod commands;

use db::Db;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  let db = match Db::open() {
    Ok(d) => d,
    Err(e) => {
      eprintln!("failed to open database: {}", e);
      std::process::exit(1);
    }
  };

  let mut builder = tauri::Builder::default();

  // Single-instance must be the first plugin registered on Windows.
  #[cfg(desktop)]
  {
    builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
      if let Some(path) = commands::pdf_arg_from(&argv) {
        use tauri::Emitter;
        let _ = app.emit("open-file", path);
      }
      if let Some(win) = tauri::Manager::get_webview_window(app, "main") {
        let _ = win.set_focus();
      }
    }));
  }

  builder
    .plugin(tauri_plugin_log::Builder::default().build())
    .plugin(tauri_plugin_dialog::init())
    .manage(db)
    .invoke_handler(tauri::generate_handler![
      commands::open_file,
      commands::save_text_as,
      commands::read_pdf_bytes,
      commands::read_pdf_bytes_b64,
      commands::recent_files,
      commands::add_recent_file,
      commands::get_settings,
      commands::set_settings,
      commands::get_ui_state,
      commands::set_ui_state,
      commands::has_credential,
      commands::set_credential,
      commands::delete_credential,
      commands::keyring_available,
      commands::ai_chat_stream,
      commands::ai_cancel,
      commands::ai_models,
      commands::get_recent_page,
      commands::set_recent_page,
      commands::initial_file,
      commands::reveal_in_explorer,
    ])
    .setup(|app| {
      // Linux/WebKitGTK: stop trackpad/keyboard gestures from zooming the whole
      // WebView frame. WebKitGTK handles these natively in GTK and ignores any JS
      // `preventDefault`, so they can only be suppressed here. There are TWO
      // distinct zoom paths and each needs a different fix:
      //
      //   1. Page zoom — Ctrl+wheel / Ctrl+(-/=) — goes through the `zoom-level`
      //      property. Pin it at 1.0 (reset on every change keeps it pinned).
      //
      //   2. Touchpad PINCH is a *separate* visual zoom driven by a private
      //      `GtkGestureZoom` that bypasses `zoom-level` (and JS) entirely — so
      //      (1) cannot catch it. The only known way to disable it is to destroy
      //      the signal handlers WebKit attached to that gesture, looked up via
      //      the private "wk-view-zoom-gesture" qdata key. We only DESTROY
      //      handlers — we never free the gesture data (that path segfaults).
      //      We then re-attach our own handlers so the same gesture can drive
      //      page zoom via a `pinch` Tauri event instead of zooming the frame.
      //
      // Ref: tauri-apps/wry#544 (upstream has no setting; confirmed by WebKit devs).
      #[cfg(target_os = "linux")]
      {
        use tauri::Emitter;
        use tauri::Manager;
        use webkit2gtk::WebViewExt;
        use webkit2gtk::glib::{gobject_ffi, Value};
        use webkit2gtk::glib::object::ObjectExt;
        use webkit2gtk::glib::translate::FromGlibPtrNone;

        if let Some(window) = app.get_webview_window("main") {
          let app_handle = app.handle().clone();
          let _ = window.with_webview(move |webview| {
            let wv = webview.inner(); // webkit2gtk::WebView on Linux

            // (1) Pin page zoom at 1.0.
            wv.set_zoom_level(1.0);
            wv.connect_zoom_level_notify(move |_wv| {
              if (_wv.zoom_level() - 1.0).abs() > f64::EPSILON {
                _wv.set_zoom_level(1.0);
              }
            });

            // (2) Native pinch gesture: destroy WebKit's handlers, then attach
            // our own so pinch drives page zoom instead of visual frame zoom.
            unsafe {
              if let Some(gesture) =
                wv.data::<gobject_ffi::GObject>("wk-view-zoom-gesture")
              {
                gobject_ffi::g_signal_handlers_destroy(gesture.as_ptr());

                use std::cell::Cell;
                use std::rc::Rc;
                use webkit2gtk::glib::Object;

                let gesture_obj = Object::from_glib_none(gesture.as_ptr());
                let last_scale = Rc::new(Cell::new(1.0_f64));

                let last = last_scale.clone();
                gesture_obj.connect_local("begin", false, move |_args| {
                  last.set(1.0);
                  None::<Value>
                });

                let last = last_scale.clone();
                gesture_obj.connect_local("scale-changed", false, move |args| {
                  let scale = args.get(1).and_then(|v| v.get::<f64>().ok()).unwrap_or(1.0);
                  let previous = last.get();
                  let ratio = if previous > 0.0 { scale / previous } else { 1.0 };
                  last.set(scale);
                  let _ = app_handle.emit("pinch", ratio);
                  None::<Value>
                });
              }
            }
          });
        }
      }

      Ok(())
    })
    .run(tauri::generate_context!())
    .expect("error while building tauri application");
}
