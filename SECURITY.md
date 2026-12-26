# Security

EdgeMeter can answer permission requests and stores API keys, so please report weaknesses privately.

Use **Security > Report a vulnerability** on GitHub. If you do not see that button, open an issue that says only that you have a security report, without any details, and we will find a private way.

Please include the version, the steps and what an attacker could reach. Only the newest version gets fixes while EdgeMeter is in beta.

Known and accepted: the app is signed ad hoc and not notarised, so macOS cannot tell who built it. Compare the SHA-256 in the release notes, or build it yourself with `npm run package`.
