# Claude Code's image with a home for Grok Build's grok. Its installer keeps the binary in ~/.grok,
# where grok keeps its sign-in too, so the sign-in volume mounts there and each run installs the
# latest grok into it; a new volume takes this folder's owner, the tester.
FROM pc-test-claude
LABEL program-clerk.test=1
RUN mkdir -p /home/tester/.grok
