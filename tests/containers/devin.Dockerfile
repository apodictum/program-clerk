# The base machine with a home for the Devin CLI's sign-in; each run installs the latest Devin CLI, so
# the image holds no Devin release of its own. The CLI's sandbox, which needs bubblewrap and socat, is
# off unless a run asks for it, and the probe doesn't.
FROM pc-test-base
LABEL program-clerk.test=1
# The sign-in volume mounts over the CLI's data folder, which keeps its credentials and its installs;
# a new volume takes this folder's owner.
RUN mkdir -p /home/tester/.local/share/devin
