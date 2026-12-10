# The base machine with a home for Copilot CLI's sign-in; each run installs the latest Copilot CLI
# from npm, so the image holds no Copilot release of its own.
FROM pc-test-base
LABEL program-clerk.test=1
# The sign-in volume mounts over Copilot CLI's home; a new volume takes this folder's owner.
RUN mkdir -p /home/tester/.copilot
