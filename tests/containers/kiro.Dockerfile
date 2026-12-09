# The base machine with unzip, which Kiro's CLI installer needs, and a home for kiro-cli's sign-in;
# each run installs the latest kiro-cli, so the image holds no Kiro release of its own.
FROM pc-test-base
LABEL program-clerk.test=1
USER root
RUN apt-get update \
  && apt-get install -y --no-install-recommends unzip \
  && rm -rf /var/lib/apt/lists/*
USER tester
# The sign-in volume mounts over kiro-cli's data folder; a new volume takes this folder's owner.
RUN mkdir -p /home/tester/.local/share/kiro-cli
