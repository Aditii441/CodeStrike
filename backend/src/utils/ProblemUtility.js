const axios = require('axios');
const { setTimeout: delay } = require('node:timers/promises');

const ONLINE_COMPILER_URL =
    'https://api.onlinecompiler.io/api/judge0';

const languages = new Map([
    ['cpp', 2],
    ['c', 1],
    ['python', 10],
    ['java', 4]
]);

const displayNames = new Map([
    ['cpp', 'C++'],
    ['java', 'Java'],
    ['c', 'C'],
    ['python', 'Python']
]);

function getJudgeConfig() {
    const provider = process.env.JUDGE0_PROVIDER || 'local';

    if (provider === 'onlinecompiler') {
        const apiKey = process.env.JUDGE0_API_KEY?.trim();

        if (!apiKey) {
            throw new Error('Execution API key is missing');
        }

        return {
            url: ONLINE_COMPILER_URL,
            headers: {
                'X-Auth-Token': apiKey
            },
            batchSize: 4,
            pollTimeout: 45000
        };
    }

    if (provider !== 'local') {
        throw new Error('Invalid execution provider');
    }

    return {
        url: (process.env.JUDGE0_URL || 'http://localhost:2358')
            .replace(/\/+$/, ''),
        headers: {},
        batchSize: Infinity,
        pollTimeout: 25000
    };
}

function normalizeLanguage(language) {
    if (typeof language !== 'string') return undefined;

    const value = language.trim().toLowerCase();

    const normalized =
        value === 'c++' ? 'cpp' :
        value === 'python3' ? 'python' :
        value;

    return languages.has(normalized) ? normalized : undefined;
}

function getLanguageById(language) {
    return languages.get(normalizeLanguage(language));
}

function getLanguageDisplayName(language) {
    return displayNames.get(normalizeLanguage(language)) ?? language;
}

async function requestBatch(options, timeout = 5000) {
    const config = getJudgeConfig();

    try {
        const { data } = await axios.request({
            ...options,
            url: `${config.url}/submissions/batch`,
            headers: config.headers,
            proxy: false,
            maxRedirects: 0,
            timeout
        });

        return data;

    } catch (error) {
        const status = error.response?.status;

        if (status === 429) {
            throw new Error('Execution service limit reached');
        }

        if (status === 401 || status === 403) {
            throw new Error('Execution service authentication failed');
        }

        throw new Error('Judging service unavailable');
    }
}

async function submitBatch(submissions) {
    if (!Array.isArray(submissions) || !submissions.length) {
        throw new Error('No test cases to judge');
    }

    const result = await requestBatch({
        method: 'POST',
        params: {
            base64_encoded: false
        },
        data: {
            submissions
        }
    });

    if (
        !Array.isArray(result) ||
        result.length !== submissions.length ||
        result.some(item =>
            typeof item?.token !== 'string' ||
            !item.token.trim()
        ) ||
        new Set(result.map(item => item.token)).size !== submissions.length
    ) {
        throw new Error(
            'Judging service did not return a token for each test case'
        );
    }

    return result;
}

async function submitToken(tokens) {
    if (
        !Array.isArray(tokens) ||
        !tokens.length ||
        tokens.some(t => typeof t !== 'string' || !t.trim()) ||
        new Set(tokens).size !== tokens.length
    ) {
        throw new Error('Invalid submission tokens');
    }

    const deadline =
        performance.now() + getJudgeConfig().pollTimeout;

    let remaining = deadline - performance.now();

    while (remaining > 0) {
        const result = await requestBatch({
            method: 'GET',
            params: {
                tokens: tokens.join(','),
                base64_encoded: false,
                fields: 'token,language_id,status_id,time,memory,stdout,stderr,compile_output,message'
            }
        }, Math.ceil(Math.min(5000, remaining)));

        if (
            !Array.isArray(result?.submissions) ||
            result.submissions.length !== tokens.length
        ) {
            throw new Error(
                'Judging service returned an incomplete batch'
            );
        }

        const byToken = new Map(
            result.submissions.map(test => [test?.token, test])
        );

        const ordered = tokens.map(token => byToken.get(token));

        if (
            ordered.some(test =>
                !Number.isInteger(test?.status_id) ||
                test.status_id < 1 ||
                test.status_id > 14
            )
        ) {
            throw new Error(
                'Judging service returned an invalid result'
            );
        }

        if (ordered.every(test => test.status_id > 2)) {
            return ordered;
        }

        await delay(
            Math.min(
                1000,
                Math.max(0, deadline - performance.now())
            )
        );

        remaining = deadline - performance.now();
    }

    throw new Error('Judging service timed out');
}

async function judgeTests(code, language, testCases) {
    const languageId = getLanguageById(language);

    if (!languageId) {
        throw new Error('Unsupported language');
    }

    if (!Array.isArray(testCases) || !testCases.length) {
        throw new Error('No test cases to judge');
    }

    const config = getJudgeConfig();

    const submissions = testCases.map(testCase => ({
        source_code: code,
        enable_network: false,
        language_id: languageId,
        stdin: testCase.input,
        expected_output: testCase.output
    }));

    const results = [];

    for (
        let i = 0;
        i < submissions.length;
        i += config.batchSize
    ) {
        const chunk = submissions.slice(
            i,
            i + config.batchSize
        );

        const batch = await submitBatch(chunk);

        const chunkResults = await submitToken(
            batch.map(result => result.token)
        );

        if (chunkResults.some(test => test.status_id === 13)) {
            throw new Error(
                'Judging service reported an internal error'
            );
        }

        results.push(...chunkResults);
    }

    return results;
}

module.exports = {
    getLanguageById,
    submitBatch,
    submitToken,
    normalizeLanguage,
    getLanguageDisplayName,
    judgeTests
};