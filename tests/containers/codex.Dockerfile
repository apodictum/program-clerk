# The base machine with a folder for Codex's sign-in volume; each run installs the latest Codex CLI
# from npm, so the image holds no Codex release of its own.
FROM pc-test-base
LABEL program-clerk.test=1
# The sign-in volume mounts here; a new volume takes this folder's owner.
RUN mkdir -p /home/tester/codex-signin
