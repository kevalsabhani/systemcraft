# Releasing

For maintainers.

## The first public copy

The public repository starts from a fresh history. `git archive` leaves out the files marked `export-ignore` in `.gitattributes`.

```bash
mkdir ../systemcraft-public && git archive GA | tar -x -C ../systemcraft-public
cd ../systemcraft-public
docker run --rm -v "$PWD:/repo:ro" ghcr.io/gitleaks/gitleaks:v8.30.1 dir --redact --no-banner /repo
git init -b main && git add -A && git commit -m "SystemCraft 1.0.0-beta.1"
```

Before you push:

- Everyone who may own part of the code, such as an employer, has agreed in writing to the MIT License.
- Written permission exists to publish `reference/aws-component-price-chart.csv` and the prices made from it, also under the MIT License.
- Put the real addresses in place of the examples. The release job stops while one is left:
  ```bash
  sed -i 's#OWNER/systemcraft#your-account/systemcraft#g' README.md DEPLOY.md
  sed -i 's#demo\.example\.com#your.demo.address#g' README.md      # or take the line about the demo out
  ```
- Set the author's name and email address of the commit to ones that may be public.
- Any secret that was ever in the old history has been revoked, even though that history stays private.

## Settings of the GitHub repository

| Where | Set |
|---|---|
| Settings → Advanced Security | Secret scanning, push protection, Dependabot alerts, private vulnerability reporting |
| Settings → Rules, for `main` | Require a pull request, passing checks and an up-to-date branch. Block force pushes |
| Settings → Actions → General | Read-only workflow permissions. Allow GitHub Actions to create pull requests: the price update needs it. Require approval for workflows from all outside contributors |
| Settings → Rules, for tags `v*` | Only maintainers can create, change or delete them |

## Each release

1. Set the same version in `package.json`, `packages/knowledge/src/version.ts` and the `docker run` line of the README, and run `npm install --package-lock-only`.
2. Give the version its date in [CHANGELOG.md](../CHANGELOG.md).
3. Run the checks in [CONTRIBUTING.md](../CONTRIBUTING.md), and `bash e2e/vm-check.sh` after a change to `deploy/`.
4. Ask each AI model a question with a real key. This costs money: `npm run eval:ai -- --live`.
5. Merge, then tag the commit: `git tag -s v1.0.0-beta.1 && git push origin v1.0.0-beta.1`.
6. The tag starts `.github/workflows/release.yml`. It builds the release, pushes the container image to `ghcr.io`, signs both, and leaves a **draft** release with the changelog as its text.
7. Download the zip from the draft, check it as in [DEPLOY.md](../DEPLOY.md#check-what-you-downloaded), and install it on a test machine. Then publish the draft. After the first release, set the container package to public in its settings on GitHub: until then nobody can fetch it.
8. Deploy it as in [DEPLOY.md](../DEPLOY.md).

`npm run release` makes the same files on your own machine, in `release/`. They are not signed.

## From beta to 1.0.0

All of these are true:

- Estimates are within ±25% of 2-3 real AWS bills.
- 10 people from outside have finished a real design, and their top problems are fixed.
- A release made by GitHub was installed and works: the zip on a VM, the container image, the command line and the GitHub Action.
- Every AI model answered with a real key.
- No critical or high security issue is open.

Accounts and the Terraform files stay experimental until someone has used them for real: accounts with a real sign-in provider and a restored backup, the Terraform files in a real AWS account.
