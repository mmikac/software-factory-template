import type { Linter } from "eslint";
import baseConfig from "../../eslint.config.ts";

const eslintConfig: Linter.Config[] = [
    ...baseConfig
];

export default eslintConfig;
