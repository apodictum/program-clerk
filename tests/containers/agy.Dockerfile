# Google's Antigravity CLI (agy) on the base machine, installed the way its docs tell a person to.
FROM pc-test-base
LABEL program-clerk.test=1
# The sign-in volume mounts over ~/.gemini; a new volume takes this folder's owner, the tester. The
# installer downloads agy itself, out of reach of curl's stall flags, so the step is capped whole.
RUN mkdir -p /home/tester/.gemini \
  && timeout 900 bash -c 'curl -fsSL --connect-timeout 20 --speed-limit 1024 --speed-time 30 \
    --retry 3 https://antigravity.google/cli/install.sh | bash' && agy --version
