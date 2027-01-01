const KEEP = [
  /^(ANTHROPIC|CLAUDE|AWS|GOOGLE|GCLOUD|CLOUD_ML|CLOUDSDK|VERTEX|AZURE)_/i,
  /^(HTTPS?|NO|ALL)_PROXY$/i,
  /^(NODE_EXTRA_CA_CERTS|SSL_CERT_FILE|SSL_CERT_DIR)$/i,
];

const DROP = [
  /SECRET|PASSWORD|PRIVATE_KEY/i,
  /(TOKEN|API_KEY)$/i,
  /^(DATABASE_URL|NODE_OPTIONS|NODE_TLS_REJECT_UNAUTHORIZED|ELECTRON_RUN_AS_NODE)$/i,
  /^(LD_|DYLD_|npm_config_|OPENAI_|SUPABASE_SERVICE|SENDGRID_|TWILIO_|DATADOG_|GCP_)/i,
  /^(PYTHONPATH|PYTHONSTARTUP|RUBYLIB|PERL5LIB|PERL5OPT|_?JAVA_(TOOL_)?OPTIONS)$/i,
  /^(GIT_SSH_COMMAND|GIT_EXEC_PATH|BASH_ENV|ENV|PROMPT_COMMAND|SHELLOPTS|IFS|ZDOTDIR|CURL_HOME)$/i,
  /^(EDITOR|VISUAL|BROWSER|PAGER|LESSOPEN|LESSCLOSE)$/i,
];

export function claudeEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(source).filter(([name]) =>
      KEEP.some((pattern) => pattern.test(name)) || !DROP.some((pattern) => pattern.test(name))),
  );
}
