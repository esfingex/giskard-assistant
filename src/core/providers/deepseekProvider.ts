/**
 * Giskard Assistant VSCode Extension — Provider: DeepSeek API Client (V3 / R1)
 * Copyright (C) 2025-2026 Giskard Project
 */

import { fetchOpenAiCompatibleModels } from './openAiCompat';

export const DEEPSEEK_DEFAULT_URL = 'https://api.deepseek.com/v1';

export async function fetchDeepseekModels(
    baseUrl: string = DEEPSEEK_DEFAULT_URL,
    apiKey?: string
): Promise<string[]> {
    return await fetchOpenAiCompatibleModels(baseUrl, apiKey);
}

export { getPeakInfo, isOfficialDeepSeekApi, type PeakInfo } from '../deepseekPeak';
