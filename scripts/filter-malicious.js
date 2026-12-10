import { promises as fs } from 'fs';
import path from 'path';
import fetch from 'node-fetch';
import crypto from 'crypto';
import _ from 'lodash';
import { parse as parseJsonc, modify, applyEdits } from 'jsonc-parser';
import { CURRENT_CONFIG_VERSION } from '../constants.js';

// Rate limit fetch to 30 requests per second using a promise queue
// https://thoughtspile.github.io/2018/07/07/rate-limit-promises/
const resolveAfter = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function rateLimit1(fn, msPerOp) {
    let wait = Promise.resolve();
    return (...a) => {
        const res = wait.then(() => fn(...a));
        wait = wait.then(() => resolveAfter(msPerOp));
        return res;
    };
}

function rateLimit(fn, windowMs, reqInWindow = 1) {
    // A battery of 1-rate-limiters
    const queue = _.range(reqInWindow).map(() => rateLimit1(fn, windowMs));
    // Circular queue cursor
    let i = 0;
    return (...a) => {
        // to enqueue, we move the cursor...
        i = (i + 1) % reqInWindow;
        // and return the rate-limited operation.
        return queue[i](...a);
    };
}

const slowFetch = rateLimit(fetch, 1000, 30);

class ConfigProcessor {
    constructor(options = {}) {
        this.apiBaseUrl = options.apiBaseUrl || 'https://duckduckgo.com/api/protection/v2';
        this.outputPath = options.outputPath || `generated/v${CURRENT_CONFIG_VERSION}/`;
        this.inputPath = options.inputPath || 'overrides/';
        this.defaultConfig = options.defaultConfig || 'features/malicious-site-protection.json';
        this.platforms = [
            { name: 'ios', configFile: 'ios-config.json', overrideFile: 'ios-override.json' },
            { name: 'macos', configFile: 'macos-config.json', overrideFile: 'macos-override.json' },
            { name: 'windows', configFile: 'windows-config.json', overrideFile: 'windows-override.json' },
            { name: 'android', configFile: 'android-config.json', overrideFile: 'android-override.json' },
        ];
    }

    generateHashPrefix(domain) {
        return crypto.createHash('sha256').update(domain).digest('hex').slice(0, 4);
    }

    async loadConfig(filePath) {
        try {
            const data = await fs.readFile(filePath, 'utf8');
            return JSON.parse(data);
        } catch (error) {
            console.error(`Error loading config ${filePath}:`, error.message);
            return null;
        }
    }

    // Source files (features/, overrides/) may contain comments (JSONC), so they
    // must be parsed leniently and edited in place to preserve those comments.
    async loadSourceConfig(filePath) {
        try {
            const text = await fs.readFile(filePath, 'utf8');
            const errors = [];
            const data = parseJsonc(text, errors);
            if (errors.length > 0) {
                throw new Error(`Failed to parse JSONC: ${JSON.stringify(errors)}`);
            }
            return { text, data };
        } catch (error) {
            console.error(`Error loading config ${filePath}:`, error.message);
            return null;
        }
    }

    // Replace a single value at jsonPath while preserving surrounding comments
    // and formatting in the source file.
    async updateSourceConfig(filePath, text, jsonPath, value) {
        try {
            const edits = modify(text, jsonPath, value, {
                formattingOptions: { tabSize: 4, insertSpaces: true },
            });
            await fs.writeFile(filePath, applyEdits(text, edits), 'utf8');
        } catch (error) {
            console.error(`Error saving config ${filePath}:`, error.message);
        }
    }

    /* 
        Is this domain still in our dataset? 
        If not, we can safely remove it from the config.
    */
    async checkDomainMatch(domain, platform) {
        const hashPrefix = this.generateHashPrefix(domain);
        const url = `${this.apiBaseUrl}/${platform}/matches?hashPrefix=${hashPrefix}`;
        try {
            const response = await slowFetch(url, {
                headers: {
                    'User-Agent':
                        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3.1 Safari/605.1.15 Ddg/18.3.1',
                },
            });
            if (!response.ok) return false;

            const data = await response.json();
            return (data.matches || []).some((match) => match.hostname === domain);
        } catch (error) {
            console.error(`Domain check failed for ${domain}:`, error.message);
            return false;
        }
    }

    /*
        For each built configuration, check if any exceptions are no longer in our dataset.
        And update the local configs accordingly to remove them everywhere.
    */
    async processConfigurations() {
        let anyUpdates = false;
        const removedDomains = new Set();
        let prBody = `This PR removes stale exemptions from the malicious site protection feature. `;
        prBody += `Domains that are not longer in our dataset can be safely removed.\\n\\n`;
        prBody += `Removed domains:\\n`;

        for (const platform of this.platforms) {
            const configPath = path.join(this.outputPath, platform.configFile);
            const config = await this.loadConfig(configPath);

            if (!config?.features?.maliciousSiteProtection) {
                continue;
            }

            const exceptions = config.features.maliciousSiteProtection.exceptions || [];
            // Check for stale exceptions
            const [
                updatedExceptions,
                removedExceptions,
            ] = await this.getUpdatedExceptions(exceptions, platform.name);

            // Add removed domains to the PR body
            removedExceptions.forEach((exception) => {
                removedDomains.add(exception.domain);
            });

            // Update platform config if any exceptions were removed
            anyUpdates = (await this.updateOverrideConfig(updatedExceptions, platform)) || anyUpdates;

            // Update default config as well
            anyUpdates = (await this.updateDefaultConfig(updatedExceptions)) || anyUpdates;
        }

        if (!anyUpdates) {
            console.log('No updates were made to any configurations.');
            return;
        }

        removedDomains.forEach((domain) => {
            prBody += ` - ${domain}\\n`;
        });

        // PR ID is a first half of the hash of the sorted list of removed domains
        const prId = crypto.createHash('sha256').update(Array.from(removedDomains).sort().join(',')).digest('hex').slice(0, 16);
        prBody += `\\nPR ID: ${prId}\\n`;
        prBody += `\\nThis PR is auto-generated. Please do not edit it manually.`;
        console.log(prBody);
    }

    /*
        Check if each exception domain is still in our dataset.
        If it is, add it to the updated exceptions.
    */
    async getUpdatedExceptions(exceptions, platformName) {
        const updatedExceptions = [];
        const removedExceptions = [];
        for (const exception of exceptions) {
            const inDataset = await this.checkDomainMatch(exception.domain, platformName);
            if (inDataset) {
                updatedExceptions.push(exception);
            } else {
                removedExceptions.push(exception);
            }
        }
        return [
            updatedExceptions,
            removedExceptions,
        ];
    }

    /*
        Update the platform override config with the removed exceptions.
    */
    async updateOverrideConfig(updatedExceptions, platform) {
        const overridePath = path.join(this.inputPath, platform.overrideFile);
        const source = await this.loadSourceConfig(overridePath);
        const existingExceptions = source?.data?.features?.maliciousSiteProtection?.exceptions;
        if (existingExceptions) {
            const updatedOverrideExceptions = existingExceptions.filter((exception) => {
                return updatedExceptions.some((updated) => updated.domain === exception.domain);
            });
            if (updatedOverrideExceptions.length !== existingExceptions.length) {
                await this.updateSourceConfig(
                    overridePath,
                    source.text,
                    [
                        'features',
                        'maliciousSiteProtection',
                        'exceptions',
                    ],
                    updatedOverrideExceptions,
                );
                return true;
            }
        }
        return false;
    }

    /*
        Update the default config with the removed exceptions.
    */
    async updateDefaultConfig(updatedExceptions) {
        const source = await this.loadSourceConfig(this.defaultConfig);
        if (source?.data?.exceptions) {
            const updatedDefaultExceptions = source.data.exceptions.filter((exception) => {
                return updatedExceptions.some((updated) => updated.domain === exception.domain);
            });
            if (updatedDefaultExceptions.length !== source.data.exceptions.length) {
                await this.updateSourceConfig(
                    this.defaultConfig,
                    source.text,
                    [
                        'exceptions',
                    ],
                    updatedDefaultExceptions,
                );
                return true;
            }
        }
        return false;
    }
}

async function main() {
    const processor = new ConfigProcessor();
    await processor.processConfigurations();
}

main().catch(console.error);
