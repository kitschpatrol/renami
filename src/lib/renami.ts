import { deepmerge } from 'deepmerge-ts'
import type { RenamiConfig } from './config'
import type { FileRenameReport } from './rename-files'
import type { FileAdapter } from './utilities/file-adapter'
import type { GlobAdapter } from './utilities/glob-adapter'
import { loadConfig } from './config'
import { renameFiles } from './rename-files'
import { ensureArray } from './utilities/array'
import { getDefaultFileAdapter } from './utilities/file-adapter'
import { getDefaultGlobAdapter } from './utilities/glob-adapter'
import log from './utilities/log'

export type RenamiReport = {
	duration: number
	rules: Array<{
		pattern: string[]
		report: FileRenameReport
	}>
}

/**
 * Gets all files matching the pattern(s) in the rules and ensures each file is
 * only processed ONCE by the last rule that matches it.
 *
 * @param rules - The rules from the Renami configuration
 *
 * @returns A 2D array where each inner array contains the files exclusively
 *   matched by a rule, in the same order as the passed-in rules
 */
async function getMaskedMatchedFiles(
	rules: RenamiConfig['rules'],
	cwd: string,
	globAdapter: GlobAdapter,
): Promise<string[][]> {
	if (!rules || rules.length === 0) {
		return []
	}

	// Keep track of all matched files to avoid processing them again
	const processedFiles = new Set<string>()

	// Process rules in reverse order (last to first)
	const reversedRules = [...rules].toReversed()
	const reversedResults: string[][] = []

	for (const rule of reversedRules) {
		// Match files for the current rule
		const matchedFiles = await globAdapter.globMatch(rule.pattern, {
			// Causes test errors...
			// gitignore: true,
			absolute: true,
			cwd,
			onlyFiles: true,
		})

		// Filter out files that have already been matched by later rules
		const exclusivelyMatchedFiles = matchedFiles.filter((file) => !processedFiles.has(file))

		// Add these files to the processed set so they won't be processed by earlier rules
		for (const file of exclusivelyMatchedFiles) {
			processedFiles.add(file)
		}

		// Add the exclusively matched files to the result
		reversedResults.push(exclusivelyMatchedFiles)
	}

	// Reverse the results back to original rule order
	return reversedResults.toReversed()
}

/**
 * Rename files according to the provided configuration. If a string is
 * provided, it will be used as the config file path.
 *
 * @returns A report of the renaming process
 */
// eslint-disable-next-line unicorn/prefer-default-parameters -- A default parameter would not replace `null`, which JavaScript callers can pass today.
export async function renami(options?: {
	/**
	 * Can be a path to config file, a config object, or undefined to attempt
	 * config discovery in accordance with Cosmiconfig's resolution strategy.
	 */
	config?: Partial<RenamiConfig> | string
	/**
	 * Path to search for config file from. Defaults to the current working
	 * directory.
	 */
	configSearchFrom?: string
	/** File adapter to use for file operations in non-Node environments. */
	fileAdapter?: FileAdapter
	/** Glob adapter to use for file operations in non-Node environments. */
	globAdapter?: GlobAdapter
}): Promise<RenamiReport> {
	const startTime = performance.now()
	const {
		config,
		configSearchFrom,
		fileAdapter = await getDefaultFileAdapter(),
		globAdapter = await getDefaultGlobAdapter(),
	} = options ?? {}

	const loadedConfig = await loadConfig(config, configSearchFrom)

	if (loadedConfig === undefined) {
		log.warn('No config found, nothing to do.')
		return {
			duration: performance.now() - startTime,
			rules: [],
		}
	}

	const {
		config: { options: defaultTransformOptions, rules },
		configCwd,
	} = loadedConfig

	if (rules === undefined || rules.length === 0) {
		log.warn('No rules found, nothing to do.')
		return {
			duration: performance.now() - startTime,
			rules: [],
		}
	}

	const renamiReport: RenamiReport = {
		duration: 0,
		rules: [],
	}

	// Get masked matched files for all rules (files exclusive to each rule)

	const maskedMatches = await getMaskedMatchedFiles(rules, configCwd, globAdapter)

	// eslint-disable-next-line unicorn/prefer-default-parameters -- A destructuring default would not replace `null` rule options from user config.
	for (const [index, { options: transformOptions, pattern, transform }] of rules.entries()) {
		const filePaths = maskedMatches[index] ?? []
		const ruleOptions = deepmerge(defaultTransformOptions, transformOptions ?? {})

		const report = await renameFiles({
			fileAdapter,
			filePaths,
			options: ruleOptions,
			transform,
		})

		renamiReport.rules.push({
			pattern: ensureArray(pattern),
			report,
		})
	}

	renamiReport.duration = performance.now() - startTime
	return renamiReport
}
