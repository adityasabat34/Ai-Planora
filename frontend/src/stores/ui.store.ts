import { create } from "zustand";

type UiState = {
  mobileNavigationOpen: boolean;
  toggleMobileNavigation: () => void;
  closeMobileNavigation: () => void;
};

export const useUiStore = create<UiState>((set) => ({
  mobileNavigationOpen: false,
  toggleMobileNavigation: () =>
    set((state) => ({ mobileNavigationOpen: !state.mobileNavigationOpen })),
  closeMobileNavigation: () => set({ mobileNavigationOpen: false }),
}));
