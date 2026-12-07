# Claude Code on the base machine, installed the way its docs tell a person to.
FROM pc-test-base
LABEL program-clerk.test=1
# The installer downloads Claude Code itself, out of reach of curl's stall flags, so the step is capped
# whole.
RUN timeout 900 bash -c 'curl -fsSL --connect-timeout 20 --speed-limit 1024 --speed-time 30 \
    --retry 3 https://claude.ai/install.sh | bash' && claude --version
