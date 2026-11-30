// Keep the shared MCP subprocess independent of the interactive CLI command graph.
import './utils/sqlite-runtime-support';
import { runLodyMcpHttpHost } from './mcp/lody-mcp-http-host';

await runLodyMcpHttpHost();
