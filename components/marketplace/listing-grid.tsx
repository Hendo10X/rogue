"use client";

import { useQuery } from "@tanstack/react-query";
import { ListingCard, ListingRow } from "./listing-card";
import { ViewToggle, useViewMode } from "@/components/ui/view-toggle";
import { ListingDetailModal } from "./listing-detail-modal";
import { Price } from "@/components/currency-provider";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { useState, useEffect, useRef } from "react";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  FavouriteIcon,
  Search01Icon,
  ArrowLeft01Icon,
  ArrowRight01Icon,
  Mail01Icon,
  SquareLock02Icon,
  MusicNote01Icon,
  Tv01Icon,
  GameController03Icon,
} from "@hugeicons/core-free-icons";
import { BrandLogo } from "./brand-icons";

function FacebookLogo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 36 36" className={className} fill="none" xmlns="http://www.w3.org/2000/svg">
      <path fill="#1877F2" d="M36 18c0-9.941-8.059-18-18-18S0 8.059 0 18c0 8.978 6.578 16.406 15.188 17.781V23.25h-4.5v-5.25h4.5v-4.032c0-4.437 2.64-6.884 6.671-6.884 1.933 0 3.957.346 3.957.346v4.352h-2.23c-2.196 0-2.881 1.362-2.881 2.76v3.458h4.896l-.782 5.25h-4.114v12.531C29.422 34.406 36 26.978 36 18z"/>
      <path fill="#ffffff" d="M24.205 23.25l.782-5.25h-4.896v-3.458c0-1.398.685-2.76 2.881-2.76h2.23v-4.352s-2.024-.346-3.957-.346c-4.032 0-6.671 2.447-6.671 6.884v4.032h-4.5v5.25h4.5v12.531a18.156 18.156 0 005.626 0V23.25h4.005z"/>
    </svg>
  );
}

function PlatformSvgIcon({ src, alt }: { src: string; alt: string }) {
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} alt={alt} className="size-5 shrink-0" />;
}

function getPlatformIcon(platform: string) {
  const p = platform.toLowerCase();

  if (p.includes("instagram")) return <PlatformSvgIcon src="/svgs/instagram-icon.svg" alt="Instagram" />;
  if (p.includes("tiktok")) return <PlatformSvgIcon src="/svgs/tiktok-icon-dark.svg" alt="TikTok" />;
  if (p.includes("telegram")) return <PlatformSvgIcon src="/svgs/telegram.svg" alt="Telegram" />;
  if (p.includes("whatsapp")) return <PlatformSvgIcon src="/svgs/whatsapp-icon.svg" alt="WhatsApp" />;
  if (p.includes("messenger")) return <PlatformSvgIcon src="/svgs/messenger.svg" alt="Messenger" />;
  if (p.includes("threads")) return <PlatformSvgIcon src="/svgs/threads.svg" alt="Threads" />;
  if (p.includes("twitter") || p.includes(" x ") || p === "x") return <PlatformSvgIcon src="/svgs/x.svg" alt="X" />;
  if (p.includes("facebook")) return <FacebookLogo className="size-5 shrink-0" />;

  if (p.includes("dating")) return <HugeiconsIcon icon={FavouriteIcon} className="text-rose-500 fill-rose-500" size={20} />;
  if (p.includes("tinder")) return <BrandLogo brand="tinder" />;
  if (p.includes("vk")) return <BrandLogo brand="vk" />;
  if (p.includes("youtube")) return <BrandLogo brand="youtube" />;
  if (p.includes("spotify")) return <BrandLogo brand="spotify" />;
  if (p.includes("netflix")) return <BrandLogo brand="netflix" />;
  if (p.includes("snapchat") || p.includes("snap")) return <BrandLogo brand="snapchat" />;
  if (p.includes("discord")) return <BrandLogo brand="discord" />;
  if (p.includes("linkedin")) return <BrandLogo brand="linkedin" />;
  if (p.includes("reddit")) return <BrandLogo brand="reddit" />;
  if (p.includes("apple")) return <BrandLogo brand="apple" />;
  if (p.includes("odnoklassniki") || p === "ok.ru") return <BrandLogo brand="odnoklassniki" />;
  if (p.includes("google voice")) return <BrandLogo brand="google" />;
  if (p.includes("gmail")) return <BrandLogo brand="gmail" />;
  if (p.includes("proton")) return <BrandLogo brand="protonmail" />;
  // Categories that are not one brand get a plain icon.
  if (p.includes("email") || p.includes("mail")) return <HugeiconsIcon icon={Mail01Icon} className="text-sky-600" size={20} />;
  if (p.includes("vpn")) return <HugeiconsIcon icon={SquareLock02Icon} className="text-emerald-600" size={20} />;
  if (p.includes("music")) return <HugeiconsIcon icon={MusicNote01Icon} className="text-violet-500" size={20} />;
  if (p.includes("streaming")) return <HugeiconsIcon icon={Tv01Icon} className="text-red-500" size={20} />;
  if (p.includes("gaming") || p.includes("game")) return <HugeiconsIcon icon={GameController03Icon} className="text-indigo-500" size={20} />;

  if (p.includes("usa")) return <span className="text-base leading-none">🇺🇸</span>;
  if (p.includes("uk")) return <span className="text-base leading-none">🇬🇧</span>;
  if (p.includes("vietnam")) return <span className="text-base leading-none">🇻🇳</span>;
  if (p.includes("philippines")) return <span className="text-base leading-none">🇵🇭</span>;
  if (p.includes("indonesia")) return <span className="text-base leading-none">🇮🇩</span>;
  if (p.includes("thailand")) return <span className="text-base leading-none">🇹🇭</span>;
  if (p.includes("india")) return <span className="text-base leading-none">🇮🇳</span>;
  if (p.includes("brazil")) return <span className="text-base leading-none">🇧🇷</span>;
  if (p.includes("colombia")) return <span className="text-base leading-none">🇨🇴</span>;
  if (p.includes("mexico")) return <span className="text-base leading-none">🇲🇽</span>;
  if (p.includes("nigeria")) return <span className="text-base leading-none">🇳🇬</span>;
  if (p.includes("germany")) return <span className="text-base leading-none">🇩🇪</span>;
  if (p.includes("france")) return <span className="text-base leading-none">🇫🇷</span>;
  if (p.includes("italy")) return <span className="text-base leading-none">🇮🇹</span>;
  if (p.includes("spain")) return <span className="text-base leading-none">🇪🇸</span>;
  if (p.includes("canada")) return <span className="text-base leading-none">🇨🇦</span>;
  if (p.includes("australia")) return <span className="text-base leading-none">🇦🇺</span>;

  return null;
}

async function fetchListings(params: {
  page?: number;
  platform?: string;
  platformGroup?: string;
  category?: string;
  search?: string;
}) {
  const searchParams = new URLSearchParams();
  if (params.page) searchParams.set("page", String(params.page));
  if (params.platform) searchParams.set("platform", params.platform);
  if (params.platformGroup) searchParams.set("platformGroup", params.platformGroup);
  if (params.category) searchParams.set("category", params.category);
  if (params.search) searchParams.set("search", params.search);
  const res = await fetch(`/api/marketplace/listings?${searchParams}`);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error ?? "Failed to fetch");
  return data;
}

function useDebounce<T>(value: T, delay: number): T {
  const [debouncedValue, setDebouncedValue] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedValue(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return debouncedValue;
}

interface ListingItem {
  id: string;
  slug: string;
  title: string;
  description: string | null;
  price: string;
  /** ₦ per piece at the bulk quantity (server-computed); null when it doesn't apply. */
  bulkPrice: number | null;
  currency: string;
  stock: number;
  platform: string;
  categoryName: string | null;
  supplierName: string;
}

const EMPTY_WALLET: { balance: string; currency: string }[] = [];

interface ListingGridProps {
  walletBalance?: { balance: string; currency: string }[];
}

export function ListingGrid({ walletBalance = EMPTY_WALLET }: ListingGridProps) {
  const [page, setPage] = useState(1);
  const [searchInput, setSearchInput] = useState("");
  const [primaryPlatform, setPrimaryPlatform] = useState("");
  const [facebookCategory, setFacebookCategory] = useState("");
  const [selectedListing, setSelectedListing] = useState<ListingItem | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const debouncedSearch = useDebounce(searchInput, 300);
  const searchRef = useRef<HTMLInputElement>(null);
  const [view, setView] = useViewMode("marketplace", "grid");

  // "/" jumps to search from anywhere on the page, as in the admin tables.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      if (e.key !== "/" || target?.closest("input, textarea, [contenteditable]")) return;
      e.preventDefault();
      searchRef.current?.focus();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const userBalance =
    walletBalance.find((w) => w.currency === "NGN")?.balance ?? "0";

  function openListingModal(item: ListingItem) {
    setSelectedListing(item);
    setModalOpen(true);
  }

  const { data, isLoading, isFetching, isError, error } = useQuery({
    queryKey: ["listings", page, primaryPlatform, facebookCategory, debouncedSearch],
    queryFn: () => {
      const params: any = { page };
      if (primaryPlatform === "facebook") {
        if (facebookCategory) params.platform = facebookCategory;
        else params.platformGroup = "facebook";
      } else if (primaryPlatform) {
        params.platform = primaryPlatform;
      }
      return fetchListings({
        ...params,
        search: debouncedSearch || undefined,
      });
    },
  });

  const { data: popular } = useQuery({
    queryKey: ["listings-popular"],
    queryFn: async () => {
      const res = await fetch("/api/marketplace/popular");
      if (!res.ok) return [];
      return ((await res.json()).items ?? []) as Array<ListingItem & { featured: boolean }>;
    },
    staleTime: 60_000,
  });
  const showPopular = !debouncedSearch && !primaryPlatform && page === 1 && (popular?.length ?? 0) > 0;

  const platforms: string[] = data?.platforms ?? [];
  const items = data?.items ?? [];
  const pagination = data?.pagination;

  const facebookPlatforms = platforms.filter((p) => p.toLowerCase().includes("facebook"));
  const otherPlatforms = platforms.filter((p) => !p.toLowerCase().includes("facebook"));

  return (
    <div className="flex flex-col gap-4">
      {/* Featured picks and best sellers, above everything else. */}
      {showPopular && (
        // Compact tiles: six fit in two short rows, so the full catalog starts
        // right below instead of a screen further down.
        <section className="flex flex-col gap-2">
          <h2 className="pl-1 text-[0.8125rem] font-medium text-muted-foreground">Popular right now</h2>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {popular!.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => openListingModal(item)}
                className="surface flex h-14 items-center gap-3 rounded-xl px-3 text-left transition-transform hover:-translate-y-0.5"
              >
                <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-white/[0.05] [&>*]:size-4">
                  {getPlatformIcon(item.platform)}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[0.8125rem] font-medium">{item.title}</span>
                  <span className="block truncate text-[0.6875rem] text-muted-foreground">
                    {item.featured ? "Featured" : "Best seller"} · {Math.round(Number(item.stock))} in stock
                  </span>
                </span>
                <span className="shrink-0 text-[0.8125rem] font-semibold tabular-nums">
                  <Price ngn={item.price} />
                </span>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Toolbar — search, platform, sub-category. */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <label className="relative flex flex-1 items-center">
          <HugeiconsIcon
            icon={Search01Icon}
            strokeWidth={2}
            className="pointer-events-none absolute left-4 size-4 text-muted-foreground"
          />
          <Input
            ref={searchRef}
            placeholder="Search listings…"
            value={searchInput}
            onChange={(e) => {
              setSearchInput(e.target.value);
              setPage(1);
            }}
            className="h-11 rounded-full pr-12 pl-10"
          />
          <kbd className="pointer-events-none absolute right-4 hidden h-5 min-w-5 items-center justify-center rounded-md bg-white/[0.06] px-1.5 font-mono text-[0.625rem] text-muted-foreground sm:inline-flex">
            /
          </kbd>
        </label>
        <Select
          value={primaryPlatform || "all"}
          onValueChange={(val) => {
            setPrimaryPlatform(val === "all" ? "" : val);
            setFacebookCategory("");
            setPage(1);
          }}
        >
          <SelectTrigger className="h-11! w-full rounded-full px-4 sm:w-[200px]">
            <SelectValue placeholder="All platforms" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All platforms</SelectItem>
            {facebookPlatforms.length > 0 && (
              <SelectItem value="facebook">
                <div className="flex items-center gap-2">
                  <FacebookLogo className="size-4 shrink-0" />
                  <span className="uppercase">Facebook</span>
                </div>
              </SelectItem>
            )}
            {otherPlatforms.map((p) => (
              <SelectItem key={p} value={p}>
                <div className="flex items-center gap-2">
                  <div className="flex size-5 shrink-0 items-center justify-center">
                    {getPlatformIcon(p)}
                  </div>
                  <span className="uppercase">{p}</span>
                </div>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        {primaryPlatform === "facebook" && facebookPlatforms.length > 0 && (
          <Select
            value={facebookCategory || "all"}
            onValueChange={(val) => {
              setFacebookCategory(val === "all" ? "" : val);
              setPage(1);
            }}
          >
            <SelectTrigger className="h-11! w-full rounded-full px-4 text-[#ffb27a] sm:w-[260px]">
              <SelectValue placeholder="All Facebook categories" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Facebook categories</SelectItem>
              {facebookPlatforms.map((p) => (
                <SelectItem key={p} value={p}>
                  <div className="flex items-center gap-2">
                    <div className="flex size-5 shrink-0 items-center justify-center">
                      {getPlatformIcon(p)}
                    </div>
                    <span className="uppercase">{p}</span>
                  </div>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </div>

      <div className="flex items-center justify-between gap-3 pl-1">
        <span className="flex items-center gap-2 text-[0.8125rem] text-muted-foreground">
          {pagination ? `Page ${page} of ${Math.max(1, pagination.totalPages)}` : "Listings"}
          {isFetching && !isLoading && <Spinner className="size-3.5" />}
        </span>
        <ViewToggle id="marketplace" value={view} onChange={setView} size="sm" />
      </div>

      <div className="relative">
        {isLoading && !data ? (
          <div className="flex min-h-[320px] items-center justify-center surface rounded-2xl">
            <Spinner className="size-6" />
          </div>
        ) : isError || !data ? (
          <div className="surface rounded-2xl px-6 py-16 text-center">
            <p className="subtext text-sm text-muted-foreground">
              {error instanceof Error ? error.message : "Failed to load listings"}
            </p>
          </div>
        ) : items.length === 0 ? (
          <div className="surface rounded-2xl px-6 py-16 text-center">
            <p className="text-sm font-medium">Nothing matches that.</p>
            <p className="subtext mt-1 text-xs text-muted-foreground">
              Try another platform or a shorter search.
            </p>
          </div>
        ) : (
          <>
            <div
              className={
                isFetching
                  ? "pointer-events-none opacity-50 transition-opacity duration-300"
                  : "transition-opacity duration-300"
              }
            >
              <div
                className={
                  view === "grid"
                    ? "grid gap-3 sm:grid-cols-2 xl:grid-cols-3"
                    : "surface flex flex-col gap-0.5 rounded-2xl p-1.5"
                }
              >
                {items.map((item: any) => {
                  const listing: ListingItem = {
                    id: String(item.id),
                    slug: String(item.slug),
                    title: String(item.title),
                    description: item.description,
                    price: String(item.price),
                    bulkPrice: item.bulkPrice == null ? null : Number(item.bulkPrice),
                    currency: String(item.currency),
                    stock: Number(item.stock),
                    platform: String(item.platform),
                    categoryName: item.categoryName,
                    supplierName: String(item.supplierName),
                  };
                  const Item = view === "grid" ? ListingCard : ListingRow;
                  return (
                    <Item
                      key={listing.id}
                      {...listing}
                      icon={getPlatformIcon(listing.platform)}
                      onViewClick={() => openListingModal(listing)}
                    />
                  );
                })}
              </div>
            </div>
            {pagination && pagination.totalPages > 1 && (
              <div className="mt-6 flex items-center justify-center gap-2">
                <Button
                  variant="outline"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="h-9 px-4"
                >
                  <HugeiconsIcon icon={ArrowLeft01Icon} strokeWidth={2} />
                  Previous
                </Button>
                <span className="flex items-center px-3 text-[0.8125rem] text-muted-foreground tabular-nums">
                  {page} / {pagination.totalPages}
                </span>
                <Button
                  variant="outline"
                  disabled={page >= pagination.totalPages}
                  onClick={() => setPage((p) => p + 1)}
                  className="h-9 px-4"
                >
                  Next
                  <HugeiconsIcon icon={ArrowRight01Icon} strokeWidth={2} />
                </Button>
              </div>
            )}
          </>
        )}
      </div>

      <ListingDetailModal
        listing={selectedListing}
        open={modalOpen}
        onOpenChange={setModalOpen}
        userBalance={userBalance}
      />
    </div>
  );
}
