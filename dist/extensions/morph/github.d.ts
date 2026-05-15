export declare function resolvePublicRepoLocator(args: any): {
    error: string;
    repo?: undefined;
} | {
    repo: any;
    error?: undefined;
};
export declare function lookupGitHubRepository(repo: any): Promise<any>;
export declare function fetchGitHubRepoSuggestions(repo: any, searchTerm: any): Promise<any>;
export declare function formatPublicRepoResolutionFailure(repo: any, detail: any, suggestions?: any[]): string;
