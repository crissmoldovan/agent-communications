//! A generated secret, copied once by Rust and never shown in the window (0.37.0, desktop design DA18 part 2; the
//! security review of phase 7b, H1 and L7): a live subscriber's token or a webhook's signing secret that `event_secret`
//! made goes from the events CLI's answer straight to the Mac's pasteboard, and the window is told only what was made and
//! that it was copied.
//!
//! - **Concealed.** Beside the text, the pasteboard carries `org.nspasteboard.ConcealedType`, the marker clipboard
//!   managers and history tools read as "do not keep this" (nspasteboard.org).
//! - **Gone in a minute.** Rust clears the pasteboard `CLEAR_AFTER` later, but only while it still holds what was written:
//!   the change count it gave after the write is the one it gives then. Anything copied since stays.
//! - **One copy, let go.** Rust overwrites its own copy as soon as it is written. The window never has it, so no state,
//!   log or screen of the app can keep it.
//!
//! The pasteboard is behind `Pasteboard`, which a test fakes.

use std::time::Duration;
use zeroize::Zeroize;

/// How long a copied secret stays on the pasteboard, at most.
pub const CLEAR_AFTER: Duration = Duration::from_secs(60);

/// The marker that asks clipboard managers not to keep what is on the pasteboard (nspasteboard.org).
pub const CONCEALED_TYPE: &str = "org.nspasteboard.ConcealedType";

/// The Mac's pasteboard, or a test's.
pub trait Pasteboard: Sync {
    /// Puts `text` on the pasteboard as plain text, marked concealed, and gives the change count after; why not
    /// otherwise.
    fn write_concealed(&self, text: &str) -> Result<isize, String>;
    /// The pasteboard's change count now, or none where it cannot be read.
    fn change_count(&self) -> Option<isize>;
    /// Empties the pasteboard.
    fn clear(&self);
}

/// Clears the pasteboard only while it still holds what was written, by its change count then (`written`); says
/// whether it did.
pub fn clear_if_unchanged(board: &dyn Pasteboard, written: isize) -> bool {
    if board.change_count() == Some(written) {
        board.clear();
        true
    } else {
        false
    }
}

/// Copies `secret` once, overwrites it, and hands the change count to `schedule`, which clears it later (`clear_later`).
/// The secret is overwritten whether or not it could be copied.
pub fn copy_once(
    board: &dyn Pasteboard,
    secret: &mut String,
    schedule: impl FnOnce(isize),
) -> Result<(), String> {
    let written = board.write_concealed(secret);
    secret.zeroize();
    let count = written?;
    schedule(count);
    Ok(())
}

/// Clears `board` `after` from now, on a thread of its own, if it still holds what was written.
pub fn clear_later(board: &'static dyn Pasteboard, written: isize, after: Duration) {
    std::thread::spawn(move || {
        std::thread::sleep(after);
        clear_if_unchanged(board, written);
    });
}

/// The Mac's general pasteboard; elsewhere there is none (and `event_secret` runs only on a Mac).
pub struct General;

/// The app's one pasteboard.
pub static GENERAL: General = General;

impl Pasteboard for General {
    fn write_concealed(&self, text: &str) -> Result<isize, String> {
        #[cfg(target_os = "macos")]
        {
            general::write_concealed(text)
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = text;
            Err("only a Mac's pasteboard takes a secret from the app".into())
        }
    }

    fn change_count(&self) -> Option<isize> {
        #[cfg(target_os = "macos")]
        {
            general::change_count()
        }
        #[cfg(not(target_os = "macos"))]
        {
            None
        }
    }

    fn clear(&self) {
        #[cfg(target_os = "macos")]
        general::clear();
    }
}

/// `NSPasteboard generalPasteboard`, through objc2, with AppKit (already linked through tao).
#[cfg(target_os = "macos")]
mod general {
    use super::CONCEALED_TYPE;
    use objc2::msg_send;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject, Bool};
    use objc2_foundation::NSString;

    #[link(name = "AppKit", kind = "framework")]
    unsafe extern "C" {}

    /// `NSPasteboardTypeString`.
    const PLAIN_TEXT: &str = "public.utf8-plain-text";

    fn board() -> Option<Retained<AnyObject>> {
        let class = AnyClass::get(c"NSPasteboard")?;
        // SAFETY: `+[NSPasteboard generalPasteboard]` returns the shared pasteboard, which objc2 retains.
        unsafe { msg_send![class, generalPasteboard] }
    }

    pub fn write_concealed(text: &str) -> Result<isize, String> {
        let board = board().ok_or("the pasteboard could not be reached")?;
        let text = NSString::from_str(text);
        let plain = NSString::from_str(PLAIN_TEXT);
        let concealed = NSString::from_str(CONCEALED_TYPE);
        let marker = NSString::from_str("");
        // SAFETY: `-clearContents` returns the new change count; `-setString:forType:` takes two NSStrings and answers
        // a BOOL.
        let wrote = unsafe {
            let _: isize = msg_send![&*board, clearContents];
            let text_set: Bool = msg_send![&*board, setString: &*text, forType: &*plain];
            let marker_set: Bool = msg_send![&*board, setString: &*marker, forType: &*concealed];
            text_set.as_bool() && marker_set.as_bool()
        };
        if !wrote {
            clear();
            return Err("the pasteboard did not take it".into());
        }
        change_count().ok_or_else(|| "the pasteboard gave no change count".into())
    }

    pub fn change_count() -> Option<isize> {
        let board = board()?;
        // SAFETY: `-changeCount` answers an NSInteger.
        Some(unsafe { msg_send![&*board, changeCount] })
    }

    pub fn clear() {
        if let Some(board) = board() {
            // SAFETY: `-clearContents` answers an NSInteger, unused here.
            let _: isize = unsafe { msg_send![&*board, clearContents] };
        }
    }
}

#[cfg(test)]
pub(crate) mod fake {
    use super::Pasteboard;
    use std::sync::Mutex;

    /// A made-up pasteboard: what was written to it, its change count, and whether a write fails.
    pub struct FakePasteboard {
        pub held: Mutex<Option<String>>,
        pub count: Mutex<isize>,
        pub refuses: bool,
    }

    impl FakePasteboard {
        pub fn new() -> Self {
            FakePasteboard {
                held: Mutex::new(None),
                count: Mutex::new(7),
                refuses: false,
            }
        }
        pub fn held(&self) -> Option<String> {
            self.held.lock().expect("held").clone()
        }
        /// Something else copied since: the count moves on.
        pub fn copied_since(&self) {
            *self.count.lock().expect("count") += 1;
            *self.held.lock().expect("held") = Some("something else".into());
        }
    }

    impl Pasteboard for FakePasteboard {
        fn write_concealed(&self, text: &str) -> Result<isize, String> {
            if self.refuses {
                return Err("the pasteboard did not take it".into());
            }
            let mut count = self.count.lock().expect("count");
            *count += 1;
            *self.held.lock().expect("held") = Some(text.to_string());
            Ok(*count)
        }
        fn change_count(&self) -> Option<isize> {
            Some(*self.count.lock().expect("count"))
        }
        fn clear(&self) {
            *self.count.lock().expect("count") += 1;
            *self.held.lock().expect("held") = None;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::fake::FakePasteboard;
    use super::*;

    const SENTINEL: &str = "whsec_sentinel-generated-not-a-secret-4f2a";

    #[test]
    fn a_secret_is_copied_once_its_own_copy_overwritten_and_its_clearing_scheduled() {
        let board = FakePasteboard::new();
        let mut secret = SENTINEL.to_string();
        let mut scheduled = None;
        copy_once(&board, &mut secret, |count| scheduled = Some(count)).expect("copied");
        assert_eq!(board.held().as_deref(), Some(SENTINEL));
        assert!(secret.is_empty(), "Rust's copy is let go");
        assert_eq!(scheduled, board.change_count());
    }

    #[test]
    fn it_clears_only_while_the_pasteboard_still_holds_what_was_written() {
        let board = FakePasteboard::new();
        let mut secret = SENTINEL.to_string();
        let mut written = 0;
        copy_once(&board, &mut secret, |count| written = count).expect("copied");
        assert!(clear_if_unchanged(&board, written));
        assert_eq!(board.held(), None);

        let board = FakePasteboard::new();
        let mut secret = SENTINEL.to_string();
        copy_once(&board, &mut secret, |count| written = count).expect("copied");
        board.copied_since();
        assert!(
            !clear_if_unchanged(&board, written),
            "what was copied since stays"
        );
        assert_eq!(board.held().as_deref(), Some("something else"));
    }

    #[test]
    fn a_pasteboard_that_refuses_it_schedules_nothing_and_its_copy_is_still_overwritten() {
        let board = FakePasteboard {
            refuses: true,
            ..FakePasteboard::new()
        };
        let mut secret = SENTINEL.to_string();
        assert!(copy_once(&board, &mut secret, |_| panic!("nothing to clear")).is_err());
        assert!(secret.is_empty());
        assert_eq!(board.held(), None);
    }

    /// The Mac's own pasteboard is reached and its change count read, with nothing written to it.
    #[cfg(target_os = "macos")]
    #[test]
    fn the_general_pasteboard_answers_its_change_count() {
        let _ = GENERAL.change_count();
    }

    #[test]
    fn the_marker_is_nspasteboards_concealed_type() {
        assert_eq!(CONCEALED_TYPE, "org.nspasteboard.ConcealedType");
        assert_eq!(CLEAR_AFTER, Duration::from_secs(60));
    }
}
