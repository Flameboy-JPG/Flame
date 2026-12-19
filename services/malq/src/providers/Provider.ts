export interface Mail {
    id?: string;
    from: string;
    to: string;
    subject: string;
    body: string;
    date: number;
}

export interface ProviderImpl {
    getDomains(): Promise<string[]>;
    createInbox(address: string): Promise<void>;
    getMail(address: string): Promise<Mail[]>;
    /**
     * Providers that generate their own addresses (e.g. API-controlled gmail
     * accounts) implement this instead of createInbox. When present, malq
     * calls generateInbox() and uses the returned address for the session
     * rather than constructing one from getDomains().
     */
    generateInbox?(): Promise<string>;
}