export declare function createApiKeySelector(config: any): () => any;
export declare function createProxySelector(config: any): () => any;
export declare function createRotatingMorphClient(ClientClass: any, buildOptions: any, selectApiKey: any, selectProxyUrl?: () => any): {};
export declare function createClients(config: any): Promise<{
    morph: any;
    warpGrep: any;
    compact: any;
    loadError: any;
    selectApiKey: () => any;
    selectProxyUrl: () => any;
} | {
    morph: {};
    warpGrep: {};
    compact: {};
    loadError: any;
    selectApiKey: any;
    selectProxyUrl: any;
}>;
