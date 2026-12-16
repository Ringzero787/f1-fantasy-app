import React, { useState, useEffect, useMemo } from 'react';
import {
  View,
  Text,
  StyleSheet,
  FlatList,
  ScrollView,
  TouchableOpacity,
  TextInput,
  Alert,
} from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useDrivers, useConstructors, useLockoutStatus } from '../../../src/hooks';
import { Loading, DriverCard, ConstructorCard, EmptyState } from '../../../src/components';
import { COLORS, SPACING, FONTS, BORDER_RADIUS, BUDGET, TEAM_SIZE } from '../../../src/config/constants';
import { useTheme } from '../../../src/hooks/useTheme';
import { useScale } from '../../../src/hooks/useScale';
import { useLayout } from '../../../src/hooks/useLayout';
import { useTeamStore, isDriverLockedOut, getLockedOutDriverIds, calculateEarlyTerminationFee } from '../../../src/store/team.store';
import { useAdminStore } from '../../../src/store/admin.store';
import { PRICING_CONFIG } from '../../../src/config/pricing.config';
import { formatDollars } from '../../../src/utils/formatters';
import { lockedAlertBody, rosterLocked } from '../../../src/utils/lineupUnlock';
import type { DriverFilter, Driver, Constructor, FantasyDriver, FantasyConstructor, FantasyTeam } from '../../../src/types';

type Tab = 'drivers' | 'constructors';
type SortOption = 'price' | 'points' | 'name' | 'priceChange' | 'team';

export default function MarketScreen() {
  const { scaledFonts, scaledSpacing, scaledIcon } = useScale();
  const theme = useTheme();
  const { numColumns } = useLayout();
  const { tab } = useLocalSearchParams<{ tab?: string }>();
  const [activeTab, setActiveTab] = useState<Tab>(tab === 'constructors' ? 'constructors' : 'drivers');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<SortOption>('price');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc');
  const [debouncedSearch, setDebouncedSearch] = useState('');

  // Quick-add state
  const [pendingDriver, setPendingDriver] = useState<Driver | null>(null);
  const [pendingConstructor, setPendingConstructor] = useState<Constructor | null>(null);
  const [pendingContractLength, setPendingContractLength] = useState<number>(PRICING_CONFIG.CONTRACT_LENGTH);

  // Sync activeTab when navigated with ?tab= param
  useEffect(() => {
    if (tab === 'constructors' || tab === 'drivers') {
      setActiveTab(tab);
    }
  }, [tab]);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(searchQuery), 300);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  const driverFilter: DriverFilter = {
    search: debouncedSearch,
    sortBy: sortBy === 'team' ? 'price' : sortBy,
    sortOrder,
  };

  const { data: drivers, isLoading: driversLoading } = useDrivers(driverFilter);
  const { data: constructors, isLoading: constructorsLoading } = useConstructors();
  const currentTeam = useTeamStore(s => s.currentTeam);
  const userTeams = useTeamStore(s => s.userTeams);
  const selectTeam = useTeamStore(s => s.selectTeam);
  const removeDriver = useTeamStore(s => s.removeDriver);
  const removeConstructor = useTeamStore(s => s.removeConstructor);
  const lockoutInfo = useLockoutStatus();
  // F-202: the calendar's lock, unless this team has an unlock open (F-199); the server's hold always locks
  const teamLocked = (team: FantasyTeam | null | undefined) => rosterLocked(lockoutInfo.isLocked, team, new Date());
  const teamById = (id: string) => (currentTeam?.id === id ? currentTeam : userTeams.find(u => u.id === id));
  const raceResults = useAdminStore(s => s.raceResults);

  const isLoading = activeTab === 'drivers' ? driversLoading : constructorsLoading;
  const teamBudget = currentTeam?.budget ?? BUDGET;

  // Map drivers/constructors to which teams they belong to (supports multi-team sell)
  const driverTeamMap = useMemo(() => {
    const map = new Map<string, { teamId: string; teamName: string }[]>();
    for (const team of userTeams) {
      for (const d of team.drivers) {
        const entries = map.get(d.driverId) || [];
        entries.push({ teamId: team.id, teamName: team.name });
        map.set(d.driverId, entries);
      }
    }
    return map;
  }, [userTeams]);

  const constructorTeamMap = useMemo(() => {
    const map = new Map<string, { teamId: string; teamName: string }[]>();
    for (const team of userTeams) {
      if (team.constructor) {
        const entries = map.get(team.constructor.constructorId) || [];
        entries.push({ teamId: team.id, teamName: team.name });
        map.set(team.constructor.constructorId, entries);
      }
    }
    return map;
  }, [userTeams]);

  // On-team driver IDs (scoped to current/selected team only)
  const onTeamDriverIds = useMemo(() => {
    if (!currentTeam) return new Set<string>();
    return new Set(currentTeam.drivers.map(d => d.driverId));
  }, [currentTeam]);

  // On-team constructor ID (current team only)
  const onTeamConstructorId = currentTeam?.constructor?.constructorId ?? null;

  // Locked-out driver IDs
  const lockedOutIds = useMemo(() => {
    const completedRaceCount = useAdminStore.getState().getCompletedRaceCount();
    return new Set(getLockedOutDriverIds(currentTeam?.driverLockouts, completedRaceCount));
  }, [currentTeam?.driverLockouts, raceResults]);

  // Calculate top 10 driver IDs by current-season points (highest points = top positions)
  const topTenDriverIds = useMemo(() => {
    if (!drivers) return new Set<string>();
    const sorted = [...drivers].sort((a, b) => (b.currentSeasonPoints || 0) - (a.currentSeasonPoints || 0));
    return new Set(sorted.slice(0, 10).map(d => d.id));
  }, [drivers]);

  // Detect "adding mode": team has open slots for this tab
  const isAddingDrivers = !!(currentTeam && currentTeam.drivers.length < TEAM_SIZE && activeTab === 'drivers');
  const isAddingConstructor = !!(currentTeam && !currentTeam.constructor && activeTab === 'constructors');

  // Sort drivers by team membership when "team" sort is selected,
  // and push unaffordable drivers to bottom when adding
  const sortedDrivers = useMemo(() => {
    if (!drivers) return drivers;
    const sorted = [...drivers];

    if (sortBy === 'team') {
      sorted.sort((a, b) => {
        const aOnTeam = driverTeamMap.has(a.id) ? 1 : 0;
        const bOnTeam = driverTeamMap.has(b.id) ? 1 : 0;
        const comparison = aOnTeam - bOnTeam;
        return sortOrder === 'desc' ? -comparison : comparison;
      });
    }

    if (isAddingDrivers) {
      // Stable sort: affordable first, unaffordable last
      sorted.sort((a, b) => {
        const aAffordable = a.price <= teamBudget ? 0 : 1;
        const bAffordable = b.price <= teamBudget ? 0 : 1;
        return aAffordable - bAffordable;
      });
    }

    return sorted;
  }, [drivers, sortBy, sortOrder, driverTeamMap, isAddingDrivers, teamBudget]);

  const toggleSort = (option: SortOption) => {
    if (sortBy === option) {
      setSortOrder(sortOrder === 'asc' ? 'desc' : 'asc');
    } else {
      setSortBy(option);
      setSortOrder('desc');
    }
  };

  const filteredConstructors = constructors?.filter((c) =>
    c.name.toLowerCase().includes(debouncedSearch.toLowerCase())
  );

  // === Quick-Add Handlers ===

  const handleAddDriver = (driver: Driver) => {
    if (!currentTeam) {
      Alert.alert('No Team', 'Create a team first before adding drivers.');
      return;
    }
    if (teamLocked(currentTeam)) {
      Alert.alert('Team Locked', lockedAlertBody(lockoutInfo.lockReason, userTeams.length));
      return;
    }
    if (currentTeam.drivers.length >= TEAM_SIZE) {
      Alert.alert('Team Full', `You already have ${TEAM_SIZE} drivers. Swap or remove a driver first.`);
      return;
    }
    if (driver.price > teamBudget) {
      Alert.alert('Insufficient Budget', `${driver.name} costs ${formatDollars(driver.price)} but you only have ${formatDollars(teamBudget)} remaining.`);
      return;
    }
    const completedRaceCount = useAdminStore.getState().getCompletedRaceCount();
    if (isDriverLockedOut(currentTeam.driverLockouts, driver.id, completedRaceCount)) {
      Alert.alert('Driver Locked Out', `${driver.name} is on lockout cooldown and cannot be added yet.`);
      return;
    }
    // Open contract picker
    setPendingDriver(driver);
    setPendingContractLength(PRICING_CONFIG.CONTRACT_LENGTH);
  };

  const handleConfirmAddDriver = () => {
    if (!pendingDriver || !currentTeam) return;
    const driver = pendingDriver;
    const completedRaceCount = Object.values(useAdminStore.getState().raceResults)
      .filter(r => r.isComplete).length;

    const newFantasyDriver: FantasyDriver = {
      driverId: driver.id,
      name: driver.name,
      shortName: driver.shortName,
      constructorId: driver.constructorId,
      purchasePrice: driver.price,
      currentPrice: driver.price,
      pointsScored: 0,
      racesHeld: 0,
      contractLength: pendingContractLength,
      addedAtRace: completedRaceCount,
    };

    const updatedTeam: FantasyTeam = {
      ...currentTeam,
      drivers: [...currentTeam.drivers, newFantasyDriver],
      totalSpent: currentTeam.totalSpent + driver.price,
      budget: currentTeam.budget - driver.price,
      racesSinceTransfer: 0,
      updatedAt: new Date(),
    };
    useTeamStore.getState().setCurrentTeam(updatedTeam);
    useTeamStore.getState().syncToFirebase();
    setPendingDriver(null);
  };

  const handleAddConstructor = (item: Constructor) => {
    if (!currentTeam) {
      Alert.alert('No Team', 'Create a team first before adding a constructor.');
      return;
    }
    if (teamLocked(currentTeam)) {
      Alert.alert('Team Locked', lockedAlertBody(lockoutInfo.lockReason, userTeams.length));
      return;
    }
    // Calculate effective budget (sell old constructor if swapping)
    const oldConstructor = currentTeam.constructor;
    let saleReturn = 0;
    if (oldConstructor) {
      const oldContractLen = oldConstructor.contractLength || PRICING_CONFIG.CONTRACT_LENGTH;
      const oldEarlyTermFee = calculateEarlyTerminationFee(oldConstructor.purchasePrice, oldContractLen, oldConstructor.racesHeld || 0);
      saleReturn = Math.max(0, oldConstructor.currentPrice - oldEarlyTermFee);
    }
    const effectiveBudget = teamBudget + saleReturn;
    if (item.price > effectiveBudget) {
      Alert.alert('Insufficient Budget', `${item.name} costs ${formatDollars(item.price)} but you only have ${formatDollars(effectiveBudget)} remaining.`);
      return;
    }
    // Open contract picker
    setPendingConstructor(item);
    setPendingContractLength(PRICING_CONFIG.CONTRACT_LENGTH);
  };

  const handleConfirmAddConstructor = () => {
    if (!pendingConstructor || !currentTeam) return;
    const item = pendingConstructor;
    const completedRaceCount = Object.values(useAdminStore.getState().raceResults)
      .filter(r => r.isComplete).length;

    const oldConstructor = currentTeam.constructor;
    let saleReturn = 0;
    let bankedPoints = 0;
    if (oldConstructor) {
      const oldContractLen = oldConstructor.contractLength || PRICING_CONFIG.CONTRACT_LENGTH;
      const oldEarlyTermFee = calculateEarlyTerminationFee(oldConstructor.purchasePrice, oldContractLen, oldConstructor.racesHeld || 0);
      saleReturn = Math.max(0, oldConstructor.currentPrice - oldEarlyTermFee);
      bankedPoints = oldConstructor.pointsScored || 0;
    }

    const fantasyConstructor: FantasyConstructor = {
      constructorId: item.id,
      name: item.name,
      purchasePrice: item.price,
      currentPrice: item.price,
      pointsScored: 0,
      racesHeld: 0,
      contractLength: pendingContractLength,
      addedAtRace: completedRaceCount,
    };

    const updatedTeam: FantasyTeam = {
      ...currentTeam,
      constructor: fantasyConstructor,
      totalSpent: currentTeam.totalSpent - (oldConstructor?.purchasePrice || 0) + item.price,
      budget: currentTeam.budget + saleReturn - item.price,
      lockedPoints: (currentTeam.lockedPoints || 0) + bankedPoints,
      updatedAt: new Date(),
    };
    useTeamStore.getState().setCurrentTeam(updatedTeam);
    useTeamStore.getState().syncToFirebase();
    setPendingConstructor(null);
  };

  // === Sell Handlers ===

  const confirmSellDriver = (driver: Driver, teamId: string) => {
    const team = userTeams.find(t => t.id === teamId);
    if (!team) return;
    const fantasyDriver = team.drivers.find(d => d.driverId === driver.id);
    if (!fantasyDriver) return;

    // Calculate sale value & profit/loss
    const { driverPrices } = useAdminStore.getState();
    const priceUpdate = driverPrices[driver.id];
    const currentMarketPrice = priceUpdate?.currentPrice ?? fantasyDriver.currentPrice;
    const contractLen = fantasyDriver.contractLength || PRICING_CONFIG.CONTRACT_LENGTH;
    const inGracePeriod = (fantasyDriver.racesHeld || 0) === 0;
    const earlyTermFee = (fantasyDriver.isReservePick || inGracePeriod) ? 0 : calculateEarlyTerminationFee(currentMarketPrice, contractLen, fantasyDriver.racesHeld || 0);
    const saleValue = Math.max(0, currentMarketPrice - earlyTermFee);
    const profitLoss = saleValue - fantasyDriver.purchasePrice;
    const profitLossStr = profitLoss >= 0 ? `+${formatDollars(profitLoss)}` : `-${formatDollars(Math.abs(profitLoss))}`;

    let message = `Bought: ${formatDollars(fantasyDriver.purchasePrice)}\nMarket: ${formatDollars(currentMarketPrice)}`;
    if (earlyTermFee > 0) {
      message += `\nEarly term fee (10% for selling before contract ends): -${formatDollars(earlyTermFee)}`;
    }
    message += `\nSale value: ${formatDollars(saleValue)}`;
    message += `\nProfit/Loss: ${profitLossStr}`;
    if (userTeams.length > 1) {
      message += `\n\nFrom: ${team.name}`;
    }

    Alert.alert(
      `Sell ${driver.name}?`,
      message,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Sell',
          style: 'destructive',
          onPress: () => {
            if (currentTeam?.id !== teamId) selectTeam(teamId);
            // Small delay to let selectTeam take effect
            setTimeout(() => removeDriver(driver.id), 50);
          },
        },
      ],
    );
  };

  const handleSellDriver = (driver: Driver) => {
    // F-202: only the teams whose lineup is open now (an unlocked team is; a held one is not)
    const owning = driverTeamMap.get(driver.id) ?? [];
    if (owning.length === 0) return;
    const teams = owning.filter(t => !teamLocked(teamById(t.teamId)));
    if (teams.length === 0) {
      Alert.alert('Team Locked', lockedAlertBody(lockoutInfo.lockReason, userTeams.length));
      return;
    }

    if (teams.length === 1) {
      confirmSellDriver(driver, teams[0].teamId);
    } else {
      // Multi-team picker
      Alert.alert(
        `Sell ${driver.name}`,
        'Which team do you want to sell from?',
        [
          ...teams.map(t => ({
            text: t.teamName,
            onPress: () => confirmSellDriver(driver, t.teamId),
          })),
          { text: 'Cancel', style: 'cancel' as const },
        ],
      );
    }
  };

  const confirmSellConstructor = (item: Constructor, teamId: string) => {
    const team = userTeams.find(t => t.id === teamId);
    if (!team || !team.constructor) return;
    const fantasyConstructor = team.constructor;

    const { constructorPrices } = useAdminStore.getState();
    const cPriceUpdate = constructorPrices[item.id];
    const currentMarketPrice = cPriceUpdate?.currentPrice ?? fantasyConstructor.currentPrice;
    const contractLen = fantasyConstructor.contractLength || PRICING_CONFIG.CONTRACT_LENGTH;
    const cInGracePeriod = (fantasyConstructor.racesHeld || 0) === 0;
    const earlyTermFee = (fantasyConstructor.isReservePick || cInGracePeriod) ? 0 : calculateEarlyTerminationFee(currentMarketPrice, contractLen, fantasyConstructor.racesHeld || 0);
    const saleValue = Math.max(0, currentMarketPrice - earlyTermFee);
    const profitLoss = saleValue - fantasyConstructor.purchasePrice;
    const profitLossStr = profitLoss >= 0 ? `+${formatDollars(profitLoss)}` : `-${formatDollars(Math.abs(profitLoss))}`;

    let message = `Bought: ${formatDollars(fantasyConstructor.purchasePrice)}\nMarket: ${formatDollars(currentMarketPrice)}`;
    if (earlyTermFee > 0) {
      message += `\nEarly term fee (10% for selling before contract ends): -${formatDollars(earlyTermFee)}`;
    }
    message += `\nSale value: ${formatDollars(saleValue)}`;
    message += `\nProfit/Loss: ${profitLossStr}`;
    if (userTeams.length > 1) {
      message += `\n\nFrom: ${team.name}`;
    }

    Alert.alert(
      `Sell ${item.name}?`,
      message,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Sell',
          style: 'destructive',
          onPress: () => {
            if (currentTeam?.id !== teamId) selectTeam(teamId);
            setTimeout(() => removeConstructor(), 50);
          },
        },
      ],
    );
  };

  const handleSellConstructor = (item: Constructor) => {
    // F-202: only the teams whose lineup is open now (an unlocked team is; a held one is not)
    const owning = constructorTeamMap.get(item.id) ?? [];
    if (owning.length === 0) return;
    const teams = owning.filter(t => !teamLocked(teamById(t.teamId)));
    if (teams.length === 0) {
      Alert.alert('Team Locked', lockedAlertBody(lockoutInfo.lockReason, userTeams.length));
      return;
    }

    if (teams.length === 1) {
      confirmSellConstructor(item, teams[0].teamId);
    } else {
      Alert.alert(
        `Sell ${item.name}`,
        'Which team do you want to sell from?',
        [
          ...teams.map(t => ({
            text: t.teamName,
            onPress: () => confirmSellConstructor(item, t.teamId),
          })),
          { text: 'Cancel', style: 'cancel' as const },
        ],
      );
    }
  };

  const pendingItem = pendingDriver || pendingConstructor;
  const handleConfirmContract = pendingDriver ? handleConfirmAddDriver : handleConfirmAddConstructor;

  return (
    <View style={[styles.container, { backgroundColor: theme.background }]}>
      {/* Back button when navigated from my-team */}
      {tab && (
        <TouchableOpacity
          style={[styles.backButton, { backgroundColor: theme.card }]}
          onPress={() => router.push('/my-team')}
          activeOpacity={0.7}
        >
          <Ionicons name="arrow-back" size={20} color={COLORS.text.primary} />
          <Text style={styles.backButtonText}>Back to My Team</Text>
        </TouchableOpacity>
      )}

      {/* Tab Selector */}
      <View style={[styles.tabContainer, { backgroundColor: theme.card }]}>
        <TouchableOpacity
          style={[styles.tab, activeTab === 'drivers' && [styles.activeTab, { backgroundColor: theme.primary }]]}
          onPress={() => setActiveTab('drivers')}
        >
          <Text style={[styles.tabText, { fontSize: scaledFonts.md }, activeTab === 'drivers' && styles.activeTabText]}>
            Drivers
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.tab, activeTab === 'constructors' && [styles.activeTab, { backgroundColor: theme.primary }]]}
          onPress={() => setActiveTab('constructors')}
        >
          <Text style={[styles.tabText, { fontSize: scaledFonts.md }, activeTab === 'constructors' && styles.activeTabText]}>
            Constructors
          </Text>
        </TouchableOpacity>
      </View>

      {/* Search Bar */}
      <View style={[styles.searchContainer, { backgroundColor: theme.card }]}>
        <Ionicons name="search" size={scaledIcon(20)} color={COLORS.text.muted} />
        <TextInput
          style={[styles.searchInput, { fontSize: scaledFonts.md }]}
          placeholder={`Search ${activeTab}...`}
          value={searchQuery}
          onChangeText={setSearchQuery}
          placeholderTextColor={COLORS.text.muted}
        />
        {searchQuery.length > 0 && (
          <TouchableOpacity onPress={() => setSearchQuery('')}>
            <Ionicons name="close-circle" size={scaledIcon(20)} color={COLORS.text.muted} />
          </TouchableOpacity>
        )}
      </View>

      {/* Team Selector (multi-team only) */}
      {userTeams.length > 1 && (
        <View style={styles.teamSelectorContainer}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.teamSelectorScroll}>
            {userTeams.map((team) => (
              <TouchableOpacity
                key={team.id}
                style={[
                  styles.teamPill,
                  { backgroundColor: theme.card, borderColor: COLORS.border.default },
                  team.id === currentTeam?.id && { borderColor: theme.primary, backgroundColor: theme.primary + '15' },
                ]}
                onPress={() => selectTeam(team.id)}
              >
                <Text
                  style={[
                    styles.teamPillText,
                    { color: COLORS.text.secondary },
                    team.id === currentTeam?.id && { color: theme.primary, fontWeight: '700' },
                  ]}
                  numberOfLines={1}
                >
                  {team.name}
                </Text>
              </TouchableOpacity>
            ))}
          </ScrollView>
        </View>
      )}

      {/* Sort Row + Budget Badge */}
      <View style={styles.sortContainer}>
        {activeTab === 'drivers' ? (
          <>
            <Text style={[styles.sortLabel, { fontSize: scaledFonts.sm }]}>Sort by:</Text>
            <View style={styles.sortOptions}>
              {(['price', 'points', 'name', 'team'] as SortOption[]).map((option) => (
                <TouchableOpacity
                  key={option}
                  style={[styles.sortButton, { backgroundColor: theme.card }, sortBy === option && [styles.sortButtonActive, { borderColor: theme.primary, backgroundColor: theme.primary + '10' }]]}
                  onPress={() => toggleSort(option)}
                >
                  <Text style={[
                    styles.sortButtonText,
                    { fontSize: scaledFonts.sm },
                    sortBy === option && [styles.sortButtonTextActive, { color: theme.primary }],
                  ]}>
                    {option.charAt(0).toUpperCase() + option.slice(1)}
                  </Text>
                  {sortBy === option && (
                    <Ionicons
                      name={sortOrder === 'asc' ? 'arrow-up' : 'arrow-down'}
                      size={14}
                      color={theme.primary}
                    />
                  )}
                </TouchableOpacity>
              ))}
            </View>
          </>
        ) : (
          <View style={{ flex: 1 }} />
        )}
        <View style={[styles.budgetBadge, { backgroundColor: theme.card, borderColor: theme.primary + '40' }]}>
          <Ionicons name="wallet-outline" size={14} color={theme.primary} />
          <Text style={[styles.budgetBadgeText, { color: theme.primary }]}>
            {formatDollars(teamBudget)}
            {currentTeam && activeTab === 'drivers' && currentTeam.drivers.length < TEAM_SIZE
              ? ` · ${TEAM_SIZE - currentTeam.drivers.length} slot${TEAM_SIZE - currentTeam.drivers.length !== 1 ? 's' : ''}`
              : ''}
            {currentTeam && activeTab === 'constructors' && !currentTeam.constructor
              ? ' · 0/1'
              : ''}
          </Text>
        </View>
      </View>

      {/* Adding Mode Banner */}
      {(isAddingDrivers || isAddingConstructor) && currentTeam && (
        <View style={[styles.addingBanner, { backgroundColor: theme.primary + '15', borderColor: theme.primary + '40' }]}>
          <Ionicons name="person-add-outline" size={16} color={theme.primary} />
          <Text style={[styles.addingBannerText, { color: theme.primary }]}>
            Adding to {currentTeam.name}
          </Text>
        </View>
      )}

      {/* Content */}
      {isLoading ? (
        <Loading message={`Loading ${activeTab}...`} />
      ) : activeTab === 'drivers' ? (
        sortedDrivers && sortedDrivers.length > 0 ? (
          <FlatList
            key={`drivers-${numColumns}`}
            data={sortedDrivers}
            keyExtractor={(item) => item.id}
            numColumns={numColumns}
            columnWrapperStyle={numColumns > 1 ? { gap: SPACING.sm } : undefined}
            renderItem={({ item }) => {
              const isOnCurrentTeam = onTeamDriverIds.has(item.id);
              const isOnAnyTeam = driverTeamMap.has(item.id);
              const teams = driverTeamMap.get(item.id);
              const driverTeamName = teams && teams.length > 0 ? teams[0].teamName : undefined;
              const canAfford = item.price <= teamBudget;
              const isDimmed = isAddingDrivers && !isOnCurrentTeam && !canAfford;
              // When adding: only highlight current team's drivers. When browsing: show all teams.
              const showOnTeam = isAddingDrivers ? isOnCurrentTeam : (isOnCurrentTeam || isOnAnyTeam);
              const showTeamName = isAddingDrivers ? currentTeam?.name : driverTeamName;
              return (
                <View style={numColumns > 1 ? { flex: 1 } : undefined}>
                <DriverCard
                  driver={item}
                  showPrice
                  showPoints
                  showPriceChange
                  isTopTen={topTenDriverIds.has(item.id)}
                  isOnTeam={showOnTeam}
                  teamName={showOnTeam ? showTeamName : undefined}
                  dimmed={isDimmed}
                  onPress={() => router.push(`/market/driver/${item.id}`)}
                  onAdd={!isOnCurrentTeam && currentTeam && canAfford ? () => handleAddDriver(item) : undefined}
                  onSell={isOnAnyTeam ? () => handleSellDriver(item) : undefined}
                />
                </View>
              );
            }}
            contentContainerStyle={styles.listContent}
            showsVerticalScrollIndicator={false}
            removeClippedSubviews
            maxToRenderPerBatch={10}
            windowSize={5}
            initialNumToRender={10}
          />
        ) : (
          <EmptyState
            icon="person-outline"
            title="No Drivers Found"
            message={searchQuery ? `No drivers match "${searchQuery}"` : 'No drivers available'}
          />
        )
      ) : filteredConstructors && filteredConstructors.length > 0 ? (
        <FlatList
          key={`constructors-${numColumns}`}
          data={filteredConstructors}
          keyExtractor={(item) => item.id}
          numColumns={numColumns}
          columnWrapperStyle={numColumns > 1 ? { gap: SPACING.sm } : undefined}
          renderItem={({ item }) => {
            const isOnCurrentTeam = onTeamConstructorId === item.id;
            const isOnAnyTeam = constructorTeamMap.has(item.id);
            const teams = constructorTeamMap.get(item.id);
            const cTeamName = teams && teams.length > 0 ? teams[0].teamName : undefined;
            const cCanAfford = item.price <= teamBudget;
            const cIsDimmed = isAddingConstructor && !isOnCurrentTeam && !cCanAfford;
            const cShowOnTeam = isAddingConstructor ? isOnCurrentTeam : (isOnCurrentTeam || isOnAnyTeam);
            const cShowTeamName = isAddingConstructor ? currentTeam?.name : cTeamName;
            return (
              <View style={numColumns > 1 ? { flex: 1 } : undefined}>
              <ConstructorCard
                constructorData={item}
                showPrice
                showPoints
                showPriceChange
                isOnTeam={cShowOnTeam}
                teamName={cShowOnTeam ? cShowTeamName : undefined}
                dimmed={cIsDimmed}
                onPress={() => router.push(`/market/constructor/${item.id}`)}
                onAdd={!isOnCurrentTeam && currentTeam && cCanAfford ? () => handleAddConstructor(item) : undefined}
                onSell={isOnAnyTeam ? () => handleSellConstructor(item) : undefined}
              />
              </View>
            );
          }}
          contentContainerStyle={styles.listContent}
          showsVerticalScrollIndicator={false}
          removeClippedSubviews
          maxToRenderPerBatch={10}
          windowSize={5}
          initialNumToRender={10}
        />
      ) : (
        <EmptyState
          icon="business-outline"
          title="No Constructors Found"
          message={searchQuery ? `No constructors match "${searchQuery}"` : 'No constructors available'}
        />
      )}

      {/* Contract Length Picker Modal */}
      {pendingItem && (
        <View style={styles.contractOverlay}>
          <View style={[styles.contractModal, { backgroundColor: theme.card }]}>
            <Text style={styles.contractTitle}>{pendingItem.name}</Text>
            <Text style={[styles.contractSubtitle, { color: theme.primary }]}>
              {formatDollars(pendingItem.price)}
            </Text>
            <Text style={styles.contractLabel}>Contract Length</Text>
            <View style={styles.contractButtons}>
              {[1, 2, 3, 4, 5].map((n) => (
                <TouchableOpacity
                  key={n}
                  style={[
                    styles.contractButton,
                    pendingContractLength === n && [styles.contractButtonActive, { borderColor: theme.primary, backgroundColor: theme.primary }],
                  ]}
                  onPress={() => setPendingContractLength(n)}
                >
                  <Text
                    style={[
                      styles.contractButtonText,
                      pendingContractLength === n && styles.contractButtonTextActive,
                    ]}
                  >
                    {n}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
            <Text style={styles.contractHint}>
              {pendingContractLength} race{pendingContractLength !== 1 ? 's' : ''}
            </Text>
            <View style={styles.contractActions}>
              <TouchableOpacity
                style={[styles.contractCancelBtn, { backgroundColor: theme.card }]}
                onPress={() => { setPendingDriver(null); setPendingConstructor(null); }}
              >
                <Text style={styles.contractCancelText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.contractConfirmBtn, { backgroundColor: theme.primary }]}
                onPress={handleConfirmContract}
              >
                <Text style={styles.contractConfirmText}>Confirm</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },

  tabContainer: {
    flexDirection: 'row',
    padding: SPACING.xs,
    margin: SPACING.md,
    borderRadius: BORDER_RADIUS.md,
    borderWidth: 1,
    borderColor: COLORS.border.default,
  },

  tab: {
    flex: 1,
    paddingVertical: SPACING.sm,
    alignItems: 'center',
    borderRadius: BORDER_RADIUS.sm,
  },

  activeTab: {
    backgroundColor: COLORS.primary,
  },

  tabText: {
    fontSize: FONTS.sizes.md,
    fontWeight: '600',
    color: COLORS.text.secondary,
  },

  activeTabText: {
    color: COLORS.white,
  },

  searchContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    marginHorizontal: SPACING.md,
    marginBottom: SPACING.md,
    paddingHorizontal: SPACING.md,
    borderRadius: BORDER_RADIUS.md,
    borderWidth: 1,
    borderColor: COLORS.border.default,
  },

  searchInput: {
    flex: 1,
    paddingVertical: SPACING.md,
    paddingHorizontal: SPACING.sm,
    fontSize: FONTS.sizes.md,
    color: COLORS.text.primary,
  },

  sortContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: SPACING.md,
    marginBottom: SPACING.md,
  },

  sortLabel: {
    fontSize: FONTS.sizes.sm,
    color: COLORS.text.secondary,
    marginRight: SPACING.sm,
  },

  sortOptions: {
    flexDirection: 'row',
    gap: SPACING.sm,
    flex: 1,
  },

  sortButton: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: SPACING.xs,
    paddingHorizontal: SPACING.sm,
    borderRadius: BORDER_RADIUS.sm,
    borderWidth: 1,
    borderColor: COLORS.border.default,
    gap: SPACING.xs,
  },

  sortButtonActive: {
    borderColor: COLORS.primary,
    backgroundColor: COLORS.primary + '10',
  },

  sortButtonText: {
    fontSize: FONTS.sizes.sm,
    color: COLORS.text.secondary,
  },

  sortButtonTextActive: {
    color: COLORS.primary,
    fontWeight: '600',
  },

  teamSelectorContainer: {
    paddingHorizontal: SPACING.md,
    marginBottom: SPACING.sm,
  },

  teamSelectorScroll: {
    gap: SPACING.sm,
  },

  teamPill: {
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.xs + 2,
    borderRadius: BORDER_RADIUS.full,
    borderWidth: 1.5,
    borderColor: COLORS.border.default,
    maxWidth: 160,
  },

  teamPillText: {
    fontSize: FONTS.sizes.sm,
    fontWeight: '600',
    color: COLORS.text.secondary,
  },

  budgetBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: SPACING.sm + 2,
    paddingVertical: SPACING.xs,
    borderRadius: BORDER_RADIUS.full,
    borderWidth: 1,
    borderColor: COLORS.border.default,
    marginLeft: SPACING.sm,
  },

  budgetBadgeText: {
    fontSize: FONTS.sizes.sm,
    fontWeight: '700',
  },

  listContent: {
    padding: SPACING.md,
    paddingTop: 0,
  },

  // Contract length picker
  contractOverlay: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    top: 0,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'flex-end',
  },
  contractModal: {
    borderTopLeftRadius: BORDER_RADIUS.lg,
    borderTopRightRadius: BORDER_RADIUS.lg,
    padding: SPACING.lg,
    paddingBottom: SPACING.xl,
  },
  contractTitle: {
    fontSize: FONTS.sizes.lg,
    fontWeight: '700',
    color: COLORS.text.primary,
    textAlign: 'center',
  },
  contractSubtitle: {
    fontSize: FONTS.sizes.md,
    color: COLORS.primary,
    fontWeight: '600',
    textAlign: 'center',
    marginTop: 2,
    marginBottom: SPACING.md,
  },
  contractLabel: {
    fontSize: FONTS.sizes.sm,
    color: COLORS.text.muted,
    fontWeight: '600',
    textAlign: 'center',
    marginBottom: SPACING.sm,
  },
  contractButtons: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: SPACING.sm,
  },
  contractButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: 2,
    borderColor: COLORS.border.default,
    alignItems: 'center',
    justifyContent: 'center',
  },
  contractButtonActive: {
    borderColor: COLORS.primary,
    backgroundColor: COLORS.primary,
  },
  contractButtonText: {
    fontSize: FONTS.sizes.lg,
    fontWeight: '700',
    color: COLORS.text.secondary,
  },
  contractButtonTextActive: {
    color: COLORS.white,
  },
  contractHint: {
    fontSize: FONTS.sizes.xs,
    color: COLORS.text.muted,
    textAlign: 'center',
    marginTop: SPACING.sm,
  },
  contractActions: {
    flexDirection: 'row',
    gap: SPACING.md,
    marginTop: SPACING.lg,
  },
  contractCancelBtn: {
    flex: 1,
    paddingVertical: SPACING.md,
    alignItems: 'center',
    borderRadius: BORDER_RADIUS.button,
    borderWidth: 1,
    borderColor: COLORS.border.default,
  },
  contractCancelText: {
    fontSize: FONTS.sizes.md,
    color: COLORS.text.secondary,
    fontWeight: '500',
  },
  contractConfirmBtn: {
    flex: 1,
    paddingVertical: SPACING.md,
    alignItems: 'center',
    borderRadius: BORDER_RADIUS.button,
    backgroundColor: COLORS.primary,
  },
  contractConfirmText: {
    fontSize: FONTS.sizes.md,
    color: COLORS.white,
    fontWeight: '600',
  },

  addingBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.xs,
    marginHorizontal: SPACING.md,
    marginBottom: SPACING.sm,
    paddingVertical: SPACING.sm,
    paddingHorizontal: SPACING.md,
    borderRadius: BORDER_RADIUS.md,
    borderWidth: 1,
  },
  addingBannerText: {
    fontSize: FONTS.sizes.sm,
    fontWeight: '700',
  },

  backButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.xs,
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.sm,
    marginHorizontal: SPACING.md,
    marginTop: SPACING.sm,
    borderRadius: BORDER_RADIUS.md,
    borderWidth: 1,
    borderColor: COLORS.border.default,
  },
  backButtonText: {
    fontSize: FONTS.sizes.sm,
    fontWeight: '600',
    color: COLORS.text.primary,
  },
});
