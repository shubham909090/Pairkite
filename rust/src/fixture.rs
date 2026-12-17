use super::*;

// The test executable and the fixture application have no production entry point.
#[tokio::test]
#[ignore = "run through qa-views.sh on Mac"]
async fn views() -> Result<()> {
    let root = PathBuf::from(std::env::var_os("ZOOP_VIEWS").context("Fixture directory")?);
    let mut e = Engine::new(root.join("adapter"));
    e.keyboard = |pid, wid| pid > 0 && wid == 1;
    let mode = root.join("mode");
    let stats = || async { e.desktop(&root, &["stats"], "").await };
    let requests: Vec<_> = (1..=3)
        .map(|n| json!({"op":"snapshot","windowId":format!("w-{n}")}))
        .collect();
    let mut rows = vec![];
    for round in 0..6 {
        for concurrent in [round % 2 == 0, round % 2 != 0] {
            let before = stats().await?["commands"].as_u64().unwrap();
            let start = Instant::now();
            let (a, b, c) = if concurrent {
                tokio::try_join!(
                    e.run(&requests[0]),
                    e.run(&requests[1]),
                    e.run(&requests[2])
                )?
            } else {
                (
                    e.run(&requests[0]).await?,
                    e.run(&requests[1]).await?,
                    e.run(&requests[2]).await?,
                )
            };
            let elapsed = start.elapsed().as_micros();
            let calls = stats().await?["commands"].as_u64().unwrap() - before - 1;
            assert_eq!(a["controls"][0]["name"], "Address Ready");
            assert_eq!(b["windowId"], "w-2");
            assert_eq!(a["batchVerify"], true);
            assert_eq!(c["controls"][0]["name"], "Ready");
            rows.push(json!({"case":if concurrent{"parallel"}else{"serial"},"micros":elapsed,"launches":calls}));
        }
        let seq = json!({"op":"batch","steps":[
            {"op":"window","action":"focus","windowId":"w-1"},
            {"op":"press","key":"ctrl+l","windowId":"w-1"},
            {"op":"snapshot","windowId":"w-1","query":"Address"}
        ]});
        let before = stats().await?["commands"].as_u64().unwrap();
        let start = Instant::now();
        let result = e.run(&seq).await?;
        let elapsed = start.elapsed().as_micros();
        let calls = stats().await?["commands"].as_u64().unwrap() - before - 1;
        let control = &result["results"][2]["controls"][0];
        assert!(string(&control["value"]).ends_with("INPUT"));
        rows.push(json!({"case":"focus-press-find","micros":elapsed,"launches":calls}));
        let before = stats().await?["commands"].as_u64().unwrap();
        let stale =
            json!({"op":"batch","steps":[seq["steps"][0],{"op":"click","ref":control["ref"]}]});
        assert!(
            e.run(&stale)
                .await
                .unwrap_err()
                .to_string()
                .contains("Nothing ran")
        );
        assert_eq!(stats().await?["commands"], before + 1);
        let click = json!({"op":"batch","steps":[{"op":"click","ref":control["ref"]},requests[0]],"waitFor":"Ready"});
        let start = Instant::now();
        let done = e.run(&click).await?;
        let elapsed = start.elapsed().as_micros();
        assert_eq!(done["observed"], true);
        assert_eq!(stats().await?["clicks"], round + 1);
        rows.push(json!({"case":"click-wait","micros":elapsed}));
        let failed = e.run(&click).await.unwrap_err();
        assert!(
            failed
                .to_string()
                .starts_with("Step 1 failed after 0 completed.")
        );
        assert_eq!(stats().await?["clicks"], round + 1);
        e.run(&json!({"op":"window","action":"focus","windowId":"w-2"}))
            .await?;
        e.run(&seq["steps"][1]).await?;
        for state in ["blur", "double", "prompt", "changed"] {
            fs::write(&mode, state)?;
            assert!(e.run(&seq["steps"][1]).await.is_err());
        }
        fs::write(&mode, "thin")?;
        let thin = e.run(&requests[0]).await?;
        assert_eq!(thin["contentMissing"], true);
        assert_eq!(thin["readRetried"], true);
        assert!(thin["controls"][0].get("ref").is_none());
        fs::write(&mode, "transient")?;
        let fresh = e.run(&requests[0]).await?;
        assert_eq!(fresh["readRetried"], true);
        assert_eq!(fresh["contentMissing"], false);
        assert!(fresh["controls"][0]["ref"].is_string());
    }
    fs::write(&mode, "")?;
    let photo = json!({"action":"photo","windowId":"w-1"});
    for mode_name in ["secret", "search"] {
        let mut read = requests[0].clone();
        fs::write(&mode, mode_name)?;
        read["query"] = json!(if mode_name == "secret" {
            "unrelated"
        } else {
            "one-time code"
        });
        let data = e.run(&read).await?;
        assert_eq!(data["ownerInputRequired"], true);
        assert!(!data.to_string().contains("fixture-secret"));
        assert!(e.check_photo(&photo).is_err());
        assert!(
            e.check_photo(&json!({"action":"photo","windowId":"w-2"}))
                .is_ok()
        );
        fs::write(&mode, "thin")?;
        e.run(&requests[0]).await?;
        assert!(e.check_photo(&photo).is_err());
        fs::write(&mode, "")?;
        e.run(&requests[0]).await?;
        e.check_photo(&photo)?;
    }
    let panel = e
        .run(&json!({"op":"surface","surface":"notification-center"}))
        .await?;
    assert_eq!(panel["windowId"], "w-4");
    let read = json!({"op":"snapshot","windowId":"w-4"});
    assert_eq!(e.run(&read).await?["controls"][0]["name"], "Expand");
    assert!(
        e.run(&json!({"op":"press","windowId":"w-4","key":"return"}))
            .await
            .is_err()
    );
    fs::write(&mode, "changed")?;
    assert!(
        e.run(&json!({"op":"click","ref":"@panel_4:e1"}))
            .await
            .is_err()
    );
    assert!(e.run(&read).await.is_err());
    fs::write(root.join("views.json"), serde_json::to_vec_pretty(&rows)?)?;
    Ok(())
}
