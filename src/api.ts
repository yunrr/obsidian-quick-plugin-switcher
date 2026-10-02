// Thin wrappers around SiYuan kernel HTTP APIs (verified against the official
// kernel sources: kernel/api/petal.go, kernel/api/bazaar.go, kernel/model/bazaar.go).
import {fetchSyncPost, getFrontend} from "siyuan";
import type {IBazaarPackage, IBazaarPackageDetail, IPetal} from "./types.ts";

interface IResponse<T> {
    code: number;
    msg: string;
    data: T;
}

const post = async <T>(url: string, data: unknown): Promise<IResponse<T> | null> => {
    try {
        return await fetchSyncPost(url, data) as unknown as IResponse<T>;
    } catch (error) {
        console.warn(`QPS: request ${url} failed:`, error);
        return null;
    }
};

/** Petal list: every installed plugin with its persisted enable state. */
export async function loadPetals(): Promise<IPetal[]> {
    const response = await post<IPetal[]>("/api/petal/loadPetals", {frontend: getFrontend()});
    if (!response || response.code !== 0 || !Array.isArray(response.data)) {
        return [];
    }
    return response.data;
}

/**
 * Enable/disable a plugin. The kernel persists the state to
 * data/storage/petal/petals.json and broadcasts a WebSocket "reloadPlugin"
 * message, so every running frontend loads/unloads the plugin live.
 */
export async function setPetalEnabled(packageName: string, enabled: boolean): Promise<string | null> {
    const response = await post<unknown>("/api/petal/setPetalEnabled", {packageName, enabled});
    if (!response || response.code !== 0) {
        return response?.msg || "setPetalEnabled failed";
    }
    return null;
}

const asPackages = (data: unknown): IBazaarPackage[] => {
    if (Array.isArray(data)) return data as IBazaarPackage[];
    if (data && typeof data === "object" && Array.isArray((data as { packages?: unknown }).packages)) {
        return (data as { packages: IBazaarPackage[] }).packages.filter(Boolean);
    }
    return [];
};

/** All bazaar packages (community catalog). */
export async function getBazaarPackages(): Promise<IBazaarPackage[]> {
    const response = await post<unknown>("/api/bazaar/getBazaarPlugin", {frontend: getFrontend()});
    if (!response || response.code !== 0) return [];
    return asPackages(response.data);
}

/** Locally installed packages with bazaar metadata. */
export async function getInstalledPackages(): Promise<IBazaarPackage[]> {
    const response = await post<unknown>("/api/bazaar/getInstalledPlugin", {frontend: getFrontend()});
    if (!response || response.code !== 0) return [];
    return asPackages(response.data).filter((pkg) => !pkg.invalidReason);
}

/** Packages with available updates (newer kernel versions; may be missing on older ones). */
export async function getUpdatedPackages(): Promise<IBazaarPackageDetail[] | null> {
    const response = await post<{ plugins?: IBazaarPackageDetail[] }>("/api/bazaar/getUpdatedPackage", {frontend: getFrontend()});
    if (!response || response.code !== 0 || !response.data) return null;
    return response.data.plugins || [];
}

export async function updatePackage(packageName: string): Promise<string | null> {
    const response = await post<unknown>("/api/bazaar/updateBazaarPackage", {
        packageName,
        packageType: "plugins",
        frontend: getFrontend(),
    });
    if (!response || response.code !== 0) {
        return response?.msg || "updateBazaarPackage failed";
    }
    return null;
}

export async function installPackage(pkg: IBazaarPackage): Promise<string | null> {
    const response = await post<unknown>("/api/bazaar/installBazaarPlugin", {
        packageName: pkg.name,
        repoURL: pkg.repoURL,
        repoHash: pkg.repoHash,
        frontend: getFrontend(),
    });
    if (!response || response.code !== 0) {
        return response?.msg || "installBazaarPlugin failed";
    }
    return null;
}

export async function uninstallPackage(packageName: string): Promise<string | null> {
    const response = await post<unknown>("/api/bazaar/uninstallBazaarPlugin", {
        packageName,
        frontend: getFrontend(),
    });
    if (!response || response.code !== 0) {
        return response?.msg || "uninstallBazaarPlugin failed";
    }
    return null;
}

/** Rendered README HTML for a bazaar package (newer kernels only). */
export async function getPackageREADME(pkg: IBazaarPackage): Promise<string | null> {
    const response = await post<{ html?: string }>("/api/bazaar/getBazaarPackageREADME", {
        packageType: "plugins",
        repoURL: pkg.repoURL,
        repoHash: pkg.repoHash,
    });
    if (!response || response.code !== 0 || !response.data || typeof response.data.html !== "string") {
        return null;
    }
    return response.data.html;
}

export interface IWorkspaceInfo {
    workspaceDir: string;
}

export async function getWorkspaceInfo(): Promise<IWorkspaceInfo | null> {
    const response = await post<IWorkspaceInfo>("/api/system/getWorkspaceInfo", {});
    if (!response || response.code !== 0) return null;
    return response.data;
}
