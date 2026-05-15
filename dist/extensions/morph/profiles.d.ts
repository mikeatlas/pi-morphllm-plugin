declare function getDefaultProfileRegistryPath(): string;
export declare function fingerprintApiKey(apiKey: any): string;
export declare function buildDefaultProfileRegistry(): {
    profiles: any[];
};
export declare function loadMorphProfileRegistry(registryPath?: string): {
    profiles: any;
};
export declare function ensureMorphProfileRegistryFile(registryPath?: string): {
    created: boolean;
    path: string;
};
export declare function saveMorphProfileRegistry(registry: any, registryPath?: string): string;
export declare function upsertProfileRegistryEntry(registry: any, entryInput: any): {
    profiles: any[];
};
export declare function listMorphProfileRegistryEntries(registry: any): any[];
export declare function removeProfileRegistryEntry(registry: any, { profileId, profileAlias }?: any): {
    profiles: any[];
    removedCount: number;
};
export declare function findProfileRegistryEntry(registry: any, { profileId, profileAlias }?: any): any;
export declare function resolveProfileApiKey(config: any, entry: any): {
    ok: boolean;
    reason: string;
    fingerprint?: undefined;
    apiKey?: undefined;
} | {
    ok: boolean;
    reason: string;
    fingerprint: any;
    apiKey?: undefined;
} | {
    ok: boolean;
    apiKey: any;
    fingerprint: any;
    reason?: undefined;
};
export declare function resolveProfileExecution(config: any, params?: any): {
    ok: boolean;
    profile: any;
    selectedApiKey: any;
    reason?: undefined;
    apiKeyFingerprint?: undefined;
} | {
    ok: boolean;
    reason: string;
    profile?: undefined;
    selectedApiKey?: undefined;
    apiKeyFingerprint?: undefined;
} | {
    ok: boolean;
    reason: string;
    profile: any;
    selectedApiKey?: undefined;
    apiKeyFingerprint?: undefined;
} | {
    ok: boolean;
    profile: any;
    selectedApiKey: any;
    apiKeyFingerprint: any;
    reason?: undefined;
};
export declare function listRemoteMorphRepos(morphClient: any): Promise<any[]>;
export declare function listRemoteMorphProfiles(morphClient: any, repoId: any): Promise<any[]>;
export declare function createRemoteMorphProfile(morphClient: any, input: any): Promise<any>;
export declare function updateRemoteMorphProfile(morphClient: any, profileId: any): Promise<any>;
export declare function deleteRemoteMorphProfile(morphClient: any, profileId: any): Promise<any>;
export declare function buildRegistryEntryFromRemoteProfile({ profile, alias, hostPattern, repoFullName, repoId, preferredModel, notes, createdWithApiKeyFingerprint, }: {
    profile: any;
    alias: any;
    hostPattern: any;
    repoFullName: any;
    repoId: any;
    preferredModel: any;
    notes: any;
    createdWithApiKeyFingerprint: any;
}): {
    profileId: string;
    alias: string;
    hostPattern: string;
    repoFullName: string;
    repoId: string;
    name: string;
    createdWithApiKeyFingerprint: string;
    preferredModel: string;
    notes: string;
};
export declare function mergeRemoteProfilesIntoRegistry(registry: any, profiles: any, defaults?: any): {
    profiles: any[];
};
export { getDefaultProfileRegistryPath };
