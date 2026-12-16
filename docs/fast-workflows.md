# Fast workflows in Zoop

Use a source build on both machines. The released Pairkite 0.5.1 client predates these commands. Build the optional Node client with `npm run build:cli` and install it with `npm install -g ./release/cli`. Existing Pairkite commands and registrations still work. A helper needs a live, approved session.

## Find the right window

```sh
zoop session
zoop windows --group
zoop snapshot w-11 w-12 w-13 --interactive
zoop snapshot w-11 --query "Shipping" --deep
```

Substitute IDs from your session. Reads can run across three windows at once. The last command searches the native result before the 600-control limit. Use deep mode only if a page is incomplete or a control is ambiguous. It gives the native reader more time. Every snapshot replaces that window’s previous references.

## Run a short plan

For a known window, focus Chrome, open its second tab and check for a heading. This example uses Windows shortcuts. Use cmd+2 on macOS.

```sh
zoop batch '[{"op":"window","action":"focus","windowId":"w-11"},{"op":"press","windowId":"w-11","key":"ctrl+2"},{"op":"snapshot","windowId":"w-11"}]' --wait-for "Shipping"
```

MCP clients can send the same array as `remote_batch({steps, waitFor:"Shipping"})`. Keep MCP running across calls. A batch needs **Use your apps**. Up to twelve steps execute in order on the host. The final step can be a snapshot or a window list. The other steps can be window, press, click, rightClick, scroll or setValue. With waitFor, the host reads up to three times for matching text and returns matching controls. The limit for starting additional reads is 1.5 seconds. An individual native read can take longer.

**Stop at a decision.** A text match means that text appeared somewhere in the window. It cannot prove a form was submitted. Never batch a confirmation that depends on a previous result. Failed actions can have side effects. Check state and avoid replaying the sequence.

## Let the owner work

When automatic pause is available, a local click, scroll or key event outside the app pauses the helper. The observer reports activity only, without key values. **Take control** is always available on the live bar. It also stops capture and the interactive terminal. Only the owner can **Give back**.

On owner-control, use `zoop wait` or `remote_session({waitMs:25000})`. Check the reply. If the owner still has control, keep waiting. After the handoff, check grants and request fresh snapshots. Work is never automatically replayed.

## Measure it

The disposable Windows job in [desktop checks](https://github.com/shubham909090/Pairkite/actions/workflows/verify-desktop.yml) runs two desktop instances against a loopback relay. Its Chrome comparison alternates separate and grouped calls on one connected MCP process. It also checks an in-page action, inspects local reports in Explorer and reads Chrome, Explorer and Notepad together. Browser content and files are disposable. Timings include local transport and native automation. They exclude model reasoning and internet latency.

### Windows runs on 6943489

Each sequence focused the test browser and selected tabs 1, 2 and 1. The runner checked the final title. Times below are milliseconds, in execution order.

| Hosted Windows runner | Separate, first focus | Batch A | Batch B | Separate, already focused | Read Chrome, Explorer and Notepad |
| --- | ---: | ---: | ---: | ---: | ---: |
| [Update and session](https://github.com/shubham909090/Pairkite/actions/runs/49935898020) | 2,694 | 160 | 157 | 319 | 1,724 |
| [Desktop checks](https://github.com/shubham909090/Pairkite/actions/runs/49935873955) | 2,358 | 259 | 248 | 497 | 1,798 |

The first sequence includes switching from a different foreground app. Compare the last three browser measurements for the already-focused case. These two samples do not establish market performance or predict latency between two homes.
