module.exports = {
  forbidden: [
    { name: "no-cycles", severity: "error", from: {}, to: { circular: true } },
    { name: "imports-resolve", severity: "error", from: {}, to: { couldNotResolve: true } },
    {
      name: "public-contracts-independent-of-server",
      severity: "error",
      from: { path: "^src/contracts/" },
      to: { path: "^src/", pathNot: "^src/contracts/" },
    },
    {
      name: "load-policy-independent-of-callers-and-transport",
      severity: "error",
      from: { path: "^src/load/" },
      to: { path: "^src/", pathNot: "^src/load/" },
    },
    {
      name: "onec-independent-of-interfaces",
      severity: "error",
      from: { path: "^src/onec/" },
      to: { path: "^src/", pathNot: "^src/(onec|load)/" },
    },
    {
      name: "chat-uses-contracts-and-injected-services",
      severity: "error",
      from: { path: "^src/chat/" },
      to: { path: "^src/", pathNot: "^src/(chat|contracts)/" },
    },
    {
      name: "clients-use-public-contracts",
      severity: "error",
      from: { path: "^(web|src/(web|crm))/" },
      to: { path: "^src/", pathNot: "^src/(contracts|web|crm)/" },
    },
    {
      name: "domain-modules-independent-of-http-and-sessions", severity: "error",
      from: { path: "^src/(agent|files|knowledge)/" },
      to: { path: "^(web/|src/(server|chat)/)" },
    },
    {
      name: "file-storage-independent-of-business-data", severity: "error",
      from: { path: "^src/files/" }, to: { path: "^src/(agent|onec|knowledge|load)/" },
    },
  ],
  options: { doNotFollow: { path: "node_modules" }, tsPreCompilationDeps: true,
    enhancedResolveOptions: { exportsFields: ["exports"], conditionNames: ["import", "node", "default"] },
    tsConfig: { fileName: "tsconfig.json" } },
};
