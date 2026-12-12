// Types for registrar.mjs (plain JS, so the render script can run it in Node as is).
export declare const PAGES: readonly ["domains", "zone", "form", "form2", "saved", "zone2", "form3", "saved2"];
export declare function domainOf(locale: string): string;
export declare function zoneOf(locale: string, page: string): string;
export declare function domainsOf(locale: string): string[];
export declare function addLabelsOf(locale: string): [string, string];
export declare function newDomainOf(locale: string): string;
export declare function titleOf(locale: string, page: string): string;
export declare function pathOf(locale: string, page: string): string;
export declare function render(locale: string, page: string): string;
