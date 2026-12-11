# Native iOS compatibility

The iPhone app and home can update at different times. The home declares the earliest app build it accepts. The app declares the earliest home compatibility level it can use.

Every native request identifies its installation and build through the common client header. It also sends the older build header for servers that predate the common contract. One server boundary checks that build before a read, action, or stream reaches its endpoint. An unsupported app asks for an update from TestFlight. The app keeps unsent drafts and stops queued actions until a supported app replaces it. Network failures keep their separate retry behavior.

The minimum build is 21. Build 20 and older send a decision with the old proposal revision and read the old proposal fields, so every Approve and Send back fails. A check before publication requires a fresh compatibility review when backend code changes. The review names the oldest supported build and gives the evidence, or explains the break that requires a higher minimum. For a floor above build 21, the release owner records a build that outside testers can install. Publication stops if the review lacks that evidence, the build is too low, or it expired. A signed-device check remains a separate release step.

The metadata answer publishes the accepted iPhone build alongside the desktop and machine limits. Older apps that send no build identity cannot receive a build-specific refusal.

The home reports its iPhone compatibility level in `/api/meta`. Level 1 is the original contract. An older home that omits the field still has level 1. Raise the app's minimum only when it needs a newer home contract. The app checks a higher minimum before normal reads, live connections, and sends, including sends from the share sheet.

If the home is too old, the app covers its screens and keeps drafts and queued work. The cover offers the home's existing Update action when a release is available. The app checks the installed home again before it reconnects after the restart.

The driver list reaches the phone only through optional additions: a new route, `GET /api/drivers`, and new fields on backend cards and conversation views. A build that predates them never calls the route and keeps its bundled marks and its own backend names; a backend added since shows on it as an unlabelled choice. A current build that meets an older server falls back the same way: capitalised backend names, bundled marks, the resolved model id instead of a readable model name, Steer offered, and Usage listing the backends with a recorded allowance.

The iPhone offers server updates under Settings › Updates. If the offered release requires a newer phone build, the page puts Open TestFlight first. A native alert explains the restart before the owner starts it. A full-screen view follows the update, including updates that start on another device. Once the server returns, the native TestFlight gate still applies if the build is unsupported.

The phone draws the update words and machine failure summary from the server. Older servers still supply the actions and target releases that the phone needs. Older phone builds retain their update display and targeted retry. Both keep the native compatibility headers on update actions.

The code lives in `server/ios_compatibility/` and `ios/Panels/Core/Networking/`. The review record is `server/ios_compatibility/review.json`. The [release procedure](../ops/ios/compatibility.md) explains the checks and the review record.

_Last verified: 2026-12-11._
