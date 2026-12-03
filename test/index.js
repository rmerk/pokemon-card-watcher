// `node --test test/` resolves the directory as a module path on current Node,
// so this entrypoint loads every test file for the npm test script.
import './alerts.test.mjs';
import './config.test.mjs';
import './watch.test.mjs';
