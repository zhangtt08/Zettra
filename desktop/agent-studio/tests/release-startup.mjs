// The normal binary is exercised only through its isolated private verifier.
import path from 'node:path';
import { verifyOwner } from './release-owner.mjs';

await verifyOwner(path.resolve(process.argv[2]), path.resolve(process.argv[3]));
