# Claude Code on the base machine, installed the way its docs tell a person to.
FROM pc-test-base
LABEL program-clerk.test=1
RUN curl -fsSL https://claude.ai/install.sh | bash && claude --version
