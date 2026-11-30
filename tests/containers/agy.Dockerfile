# Google's Antigravity CLI (agy) on the base machine, installed the way its docs tell a person to.
FROM pc-test-base
LABEL program-clerk.test=1
# The sign-in volume mounts over ~/.gemini; a new volume takes this folder's owner, the tester.
RUN mkdir -p /home/tester/.gemini \
  && curl -fsSL https://antigravity.google/cli/install.sh | bash && agy --version
