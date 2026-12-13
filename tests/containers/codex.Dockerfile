# The base machine with a folder for Codex's sign-in volume; each run installs the latest Codex CLI
# from npm, so the image holds no Codex release of its own.
FROM pc-test-base
LABEL program-clerk.test=1
# STAGE=limits answers Codex's question in its terminal interface.
USER root
RUN apt-get update \
  && apt-get install -y --no-install-recommends tmux \
  && rm -rf /var/lib/apt/lists/*
USER tester
# The sign-in volume mounts here; a new volume takes this folder's owner.
RUN mkdir -p /home/tester/codex-signin
