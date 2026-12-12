mod common;

use common::TestEnv;

#[test]
fn unknown_command_is_a_usage_error() {
    let e = TestEnv::new().run(&["frobnicate"]).err(2);
    assert_eq!(e["kind"], "usage");
    assert!(e["message"].as_str().unwrap().contains("frobnicate"), "{e}");
}

#[test]
fn unknown_flag_is_a_usage_error() {
    let e = TestEnv::new().run(&["info", "--bogus"]).err(2);
    assert_eq!(e["kind"], "usage");
    assert!(e["message"].as_str().unwrap().contains("--bogus"), "{e}");
}

#[test]
fn no_command_is_a_usage_error() {
    let e = TestEnv::new().run(&[]).err(2);
    assert_eq!(e["kind"], "usage");
    assert!(e["message"].as_str().unwrap().contains("command"), "{e}");
}

#[test]
fn verbose_flag_is_accepted_anywhere() {
    let t = TestEnv::new();
    assert_eq!(t.run(&["--verbose", "info"]).code, 0);
    assert_eq!(t.run(&["info", "-v"]).code, 0);
}
