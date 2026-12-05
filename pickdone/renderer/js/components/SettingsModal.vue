<template>

  <div class="modal-container modal-container--settings" @click="maskClickHide">
    <div class="modal-tablecloth modal-tablecloth--body" @click="maskClickHide">
      <div class="modal modal--settings modal--settings-center" role="dialog" aria-modal="true" :aria-label="$t('statsE.SettingsModal.settingsTitle')" @keydown.esc="close">
        <!-- Left sidebar: semantic role=tab nav list (macOS/Linear pattern) + search + version -->
        <nav class="settings-nav" :aria-label="$t('settings.settingsNavLabel')">
          <div class="settings-search">
            <div class="settings-search__box">
              <app-icon name="search" :size="14"/>
              <input type="text" class="settings-search__input" :placeholder="$t('statsH.SettingsModal.searchSettings')"
                     :aria-label="$t('statsH.SettingsModal.searchSettings')" v-model="searchQ" @input="applySearchFilter"
                     @keydown.esc.stop.prevent="onSearchEsc"/>
              <button v-if="searchQ" type="button" class="settings-search__clear close-x close-x--sm" :aria-label="$t('statsE.SettingsModal.clearSearch')" @click="clearSearch"></button>
            </div>
          </div>
          <button v-for="t in tabs" :key="t[0]" type="button" role="tab" class="settings-nav__item"
                  :class="{ 'is-active': !searching && tab === t[0] }" :aria-selected="!searching && tab === t[0]" :tabindex="tab === t[0] ? 0 : -1"
                  @click="selectTab(t[0])" @keydown.up.prevent="moveNav(-1)" @keydown.down.prevent="moveNav(1)"
                  @keydown.home.prevent="moveNav('home')" @keydown.end.prevent="moveNav('end')">
            <app-icon :name="t[2]" :size="15" class="settings-nav__icon"/>
            <span>{{ t[1] }}</span>
          </button>
          <div class="settings-nav__footer"><span class="settings-nav__version">v{{ appVersion }}</span></div>
        </nav>
        <!-- Right pane: 48px header (title + active-tab breadcrumb + close) + single scroll viewport -->
        <div class="settings-main">
          <header class="settings-header">
            <span class="settings-header__title">{{ $t('statsE.SettingsModal.settingsTitle') }}</span>
            <span class="settings-header__sep" aria-hidden="true">/</span>
            <span class="settings-header__tab">{{ searching ? $t('statsE.SettingsModal.searchResultsTab') : activeTabLabel }}</span>
            <button type="button" class="settings-header__close close-x" :title="$t('statsE.SettingsModal.closeBtn')" :aria-label="$t('statsE.SettingsModal.closeBtn')" @click="close"></button>
          </header>
          <div class="modal__body modal__body--body-no-padding settings-modal-body" @wheel.passive="onBodyWheel">
          <div v-if="searchEmpty" class="settings-search-empty">{{ $t('statsH.SettingsModal.searchEmpty') }}</div>

          <!-- General -->
          <div v-show="searching || tab==='general'" class="tab-panel">
            <div class="form">
              <div class="form-label">{{ $t('statsE.SettingsModal.basicSection') }}</div>
              <div class="form-item"><span class="form-item__label">{{ $t('statsE.SettingsModal.usernameLabel') }}</span>
                <div class="form-item__control">
                  <el-input size="small" class="ctl-md" maxlength="20" :aria-label="$t('statsE.SettingsModal.usernameLabel')"
                            :placeholder="$t('statsE.SettingsModal.enterToSaveHint')"
                            v-model="nameDraft" @keydown.enter="e => { if (e.isComposing || e.keyCode === 229) return; saveName() }" @blur="saveName"/>
                </div></div>
              <div class="form-item"><span class="form-item__label">{{ $t('statsE.SettingsModal.launchAtStartupLabel') }}</span><div class="form-item__control"><el-switch :model-value="st.runWhenComputerStart" @change="v=>set({runWhenComputerStart:v})"/></div></div>
              <div class="form-item"><span class="form-item__label">{{ $t('statsE.SettingsModal.hideOnLaunchLabel') }}</span><div class="form-item__control"><el-switch :model-value="st.hideMainWindowOnStartup" @change="v=>set({hideMainWindowOnStartup:v})"/></div></div>
              <div class="form-item"><span class="form-item__label" :title="$t('statsE.SettingsModal.closeToTrayHint')">{{ $t('statsE.SettingsModal.closeToTrayLabel') }}</span><div class="form-item__control"><el-switch :model-value="st.closeActionMinimize !== false" :aria-label="$t('statsE.SettingsModal.closeToTrayLabel')" @change="v=>set({closeActionMinimize:v})"/></div></div>
              <div class="form-item"><span class="form-item__label" :title="$t('statsE.SettingsModal.hwAccelRestartTip')">{{ $t('statsE.SettingsModal.hardwareAccelLabel') }}</span><div class="form-item__control"><el-switch :model-value="st.enableHardwareAcceleration" @change="setHwAccel"/></div></div>
              <div class="form-item"><span class="form-item__label">{{ $t('statsE.SettingsModal.parentChecksSubtasksLabel') }}</span><div class="form-item__control"><el-switch :model-value="st.isCompleteWithSubtasks" @change="v=>set({isCompleteWithSubtasks:v})"/></div></div>
              <div class="form-item"><span class="form-item__label">{{ $t('statsE.SettingsModal.languageLabel') }}</span>
                <div class="form-item__control">
                  <el-select size="small" class="ctl-md" :model-value="currentLocale" @change="onLangChange" :aria-label="$t('statsE.SettingsModal.languageLabel')">
                    <el-option v-for="l in langOptions" :key="l[0]" :label="l[1]" :value="l[0]"/>
                  </el-select>
                </div></div>
            </div>
            <div class="form">
              <div class="form-label">{{ $t('statsE.SettingsModal.defaultsSection') }}</div>
              <div class="form-item"><span class="form-item__label">{{ $t('statsE.SettingsModal.newTasksGoToLabel') }}</span>
                <div class="form-item__control">
                  <el-select size="small" :model-value="st.newTodoDefaultSort" @change="v=>set({newTodoDefaultSort:v})" class="ctl-sm">
                    <el-option v-for="o in enumOptions('newTodoDefaultSort')" :key="o.v" :label="$t(o.l)" :value="o.v"/>
                  </el-select>
                </div></div>
              <div class="form-item"><span class="form-item__label">{{ $t('statsE.SettingsModal.defaultCategoryLabel') }}</span>
                <div class="form-item__control">
                  <el-select size="small" :model-value="st.newTodoCategoryId" @change="v=>set({newTodoCategoryId:v})" class="ctl-md">
                    <el-option :label="$t('statsE.SettingsModal.noCategoryOption')" :value="0"/>
                    <el-option v-for="c in $store.getters['category/roots']" :key="c.categoryId" :label="c.categoryName" :value="c.categoryId"/>
                  </el-select>
                </div></div>
              <div class="form-item"><span class="form-item__label">{{ $t('statsE.SettingsModal.notifyDurationLabel') }}</span>
                <div class="form-item__control">
                  <el-radio-group size="small" :model-value="String(st.notificationTimeoutInterval)" @change="v=>set({notificationTimeoutInterval:+v})" :aria-label="$t('statsE.SettingsModal.notifyDurationLabel')">
                    <el-radio-button value="30000">{{ $t('statsE.SettingsModal.intervalThirtySec') }}</el-radio-button>
                    <el-radio-button value="120000">{{ $t('statsE.SettingsModal.intervalTwoMin') }}</el-radio-button>
                    <el-radio-button value="300000">{{ $t('statsE.SettingsModal.intervalFiveMin') }}</el-radio-button>
                  </el-radio-group>
                </div></div>
              <div class="form-item"><span class="form-item__label">{{ $t('statsH.Onboarding.replayLabel2') }}</span>
                <div class="form-item__control"><button type="button" class="mini" @click="replayOnboarding">{{ $t('statsH.Onboarding.replayBtn') }}</button></div></div>
            </div>
            <div class="form">
              <div class="form-label">{{ $t('statsE.SettingsModal.securityPrivacySection') }}</div>
              <div class="form-item"><span class="form-item__label">{{ $t('statsE.SettingsModal.securityLockLabel') }}</span><div class="form-item__control"><el-switch :model-value="st.enableSecurityLock" @change="onLockToggle"/></div></div>
              <!-- J-audit 2026-10-22 P1: always render password row so a fresh user can set a password before enabling the lock -->
              <div class="form-item">
                <div class="form-item__meta">
                  <span class="form-item__label">{{ $t('statsE.SettingsModal.lockPasswordLabel') }}</span>
                  <span v-if="!st.securityLockPassword" class="tip">{{ $t('statsE.SettingsModal.lockNeedsPassword') }}</span>
                </div>
                <div class="form-item__control form-item__control--inline">
                  <el-input size="small" class="ctl-md" show-password :aria-label="$t('statsE.SettingsModal.lockPasswordLabel')"
                            :placeholder="st.securityLockPassword ? $t('statsE.SettingsModal.lockPasswordSetPh') : $t('statsE.SettingsModal.lockPasswordEmptyPh')"
                            :model-value="lockPwDraft" @change="saveLockPassword($event)"/>
                  <button v-if="st.enableSecurityLock" type="button" class="mini" @click="setLockTest">{{ $t('statsE.SettingsModal.lockNowBtn') }}</button>
                </div></div>
            </div>
            <!-- Features: Projects, Dependency view, Work episodes, and Habit tracker (all ordinary feature switches) -->
            <div class="form">
              <div class="form-label">{{ $t('statsE.SettingsModal.featuresSection') }}</div>
              <div class="form-item">
                <div class="form-item__meta">
                  <span class="form-item__label">{{ $t('statsE.SettingsModal.sProjectsLabel') }}</span>
                  <span class="tip">{{ $t('statsE.SettingsModal.sProjectsTip') }}</span>
                </div>
                <div class="form-item__control"><el-switch :model-value="st.showProjectsModule === true" @change="v=>set({showProjectsModule:v})"/></div></div>
              <div class="form-item">
                <div class="form-item__meta">
                  <span class="form-item__label">{{ $t('statsE.SettingsModal.sDeps') }}</span>
                  <span class="tip">{{ $t('statsE.SettingsModal.sDepsTip') }}</span>
                </div>
                <div class="form-item__control"><el-switch :model-value="st.showDepsModule === true" @change="v=>set({showDepsModule:v})"/></div></div>
              <div class="form-item">
                <div class="form-item__meta">
                  <span class="form-item__label">{{ $t('statsE.SettingsModal.sWork') }}</span>
                  <span class="tip">{{ $t('statsE.SettingsModal.sWorkTip') }}</span>
                </div>
                <div class="form-item__control"><el-switch :model-value="st.workEpisode === true" @change="v=>set({workEpisode:v})"/></div></div>
              <div class="form-item">
                <div class="form-item__meta">
                  <span class="form-item__label">{{ $t('statsE.SettingsModal.habitExperimentalLabel') }}</span>
                  <span class="tip">{{ $t('statsE.SettingsModal.sHabitTip') }}</span>
                </div>
                <div class="form-item__control"><el-switch :model-value="st.showHabitModule === true" @change="v=>set({showHabitModule:v})"/></div></div>
            </div>
            <div class="form">
              <div class="form-label">{{ $t('statsE.SettingsModal.devSection') }}</div>
              <div class="form-item">
                <div class="form-item__meta">
                  <span class="form-item__label">{{ $t('statsE.SettingsModal.sDev') }}</span>
                  <span class="tip">{{ $t('statsE.SettingsModal.devHint') }}</span>
                </div>
                <div class="form-item__control"><el-switch :model-value="st.developerMode === true" @change="v=>set({developerMode:v})"/></div></div>
              <div v-show="st.developerMode === true">
                <div class="form-item"><span class="form-item__label">{{ $t('statsE.SettingsModal.sTodayX') }}</span><div class="form-item__control"><el-switch :model-value="st.showTodayXModule === true" @change="v=>set({showTodayXModule:v})"/></div></div>
                <div class="form-item"><span class="form-item__label">{{ $t('statsE.SettingsModal.maxRepeatGroupLabel') }}</span>
                  <div class="form-item__control">
                    <el-radio-group size="small" :model-value="st.maxRepeat" @change="v=>set({maxRepeat:v})" :aria-label="$t('statsE.SettingsModal.maxRepeatGroupLabel')">
                      <el-radio-button v-for="o in ['1','2','3','5']" :key="o" :value="o">{{ o }}</el-radio-button>
                    </el-radio-group>
                  </div></div>
              </div>
            </div>
          </div>

          <!-- Appearance & Display (Theme + List Display + Calendar Display + Sidebar Weather) -->
          <div v-show="searching || tab==='appearance'" class="tab-panel">
            <div class="form">
              <div class="form-label">{{ $t('statsE.SettingsModal.themeSection') }}</div>
              <div class="form-item" :data-search-alias="$t('statsE.SettingsModal.themeSearchAlias')"><span class="form-item__label">{{ $t('statsE.SettingsModal.colorModeLabel') }}</span>
                <div class="form-item__control">
                  <el-radio-group size="small" :model-value="st.colorMode||'light'" @change="v=>set({colorMode:v})" :aria-label="$t('statsE.SettingsModal.colorModeLabel')">
                    <el-radio-button v-for="o in enumOptions('colorMode')" :key="o.v" :value="o.v">{{ $t(o.l) }}</el-radio-button>
                  </el-radio-group>
                </div></div>
            </div>
            <div class="form">
              <div class="form-label">{{ $t('statsE.SettingsModal.listDisplaySection') }}</div>
              <div class="form-item"><span class="form-item__label">{{ $t('statsE.SettingsModal.mainSortModeLabel') }}</span>
                <div class="form-item__control">
                  <el-select size="small" :model-value="st.sortMode" @change="v=>set({sortMode:v})" class="ctl-md" :aria-label="$t('statsE.SettingsModal.mainSortModeLabel')">
                    <el-option v-for="o in enumOptions('sortMode')" :key="o.v" :label="$t(o.l)" :value="o.v"/>
                  </el-select>
                </div></div>
              <div class="form-item"><span class="form-item__label">{{ $t('statsE.SettingsModal.showCompletedLabel') }}</span><div class="form-item__control"><el-switch :model-value="st.showComplete" @change="v=>{set({showComplete:v})}"/></div></div>
              <div class="form-item"><span class="form-item__label">{{ $t('statsE.SettingsModal.showNoDateLabel') }}</span><div class="form-item__control"><el-switch :model-value="st.showNoDate" @change="v=>{set({showNoDate:v})}"/></div></div>
              <div class="form-item"><span class="form-item__label">{{ $t('statsE.SettingsModal.keepExpiredCompletedLabel') }}</span>
                <div class="form-item__control">
                  <el-select size="small" :model-value="st.expiredCompletedTodoRange" @change="v=>{set({expiredCompletedTodoRange:v})}" class="ctl-sm" :aria-label="$t('statsE.SettingsModal.keepExpiredCompletedLabel')">
                    <el-option v-for="o in enumOptions('expiredCompletedTodoRange')" :key="o.v" :label="$t(o.l)" :value="o.v"/>
                  </el-select>
                </div></div>
              <div class="form-item"><span class="form-item__label">{{ $t('statsE.SettingsModal.keepExpiredUncompletedLabel') }}</span>
                <div class="form-item__control">
                  <el-select size="small" :model-value="st.expiredUncompletedTodoRange" @change="v=>{set({expiredUncompletedTodoRange:v})}" class="ctl-sm" :aria-label="$t('statsE.SettingsModal.keepExpiredUncompletedLabel')">
                    <el-option v-for="o in enumOptions('expiredUncompletedTodoRange')" :key="o.v" :label="$t(o.l)" :value="o.v"/>
                  </el-select>
                </div></div>
              <div class="form-item"><span class="form-item__label">{{ $t('statsE.SettingsModal.upcomingRangeLabel') }}</span>
                <div class="form-item__control">
                  <el-select size="small" :model-value="st.upcomingTodoRange" @change="v=>{set({upcomingTodoRange:v})}" class="ctl-sm" :aria-label="$t('statsE.SettingsModal.upcomingRangeLabel')">
                    <el-option v-for="o in enumOptions('upcomingTodoRange')" :key="o.v" :label="$t(o.l)" :value="o.v"/>
                  </el-select>
                </div></div>
              <div class="form-item"><span class="form-item__label">{{ $t('statsE.SettingsModal.descLinesLabel') }}</span>
                <div class="form-item__control form-item__control--slider">
                  <el-slider size="small" class="ctl-slider" :min="1" :max="6" v-model="localDescLines" :format-tooltip="v => $t('statsE.SettingsModal.descLinesUnit', { n: v })" @change="v=>set({todoDescriptionDisplayLineNumber:v})" :aria-label="$t('statsE.SettingsModal.descLinesLabel')"/>
                  <span class="tip ctl-slider__val">{{ $t('statsE.SettingsModal.descLinesUnit', { n: localDescLines }) }}</span>
                </div></div>
              <div class="form-item"><span class="form-item__label">{{ $t('statsE.SettingsModal.checkboxFollowColorLabel') }}</span><div class="form-item__control"><el-switch :model-value="st.isCompleteCheckboxColorFollow" @change="v=>set({isCompleteCheckboxColorFollow:v})"/></div></div>
              <div class="form-item"><span class="form-item__label">{{ $t('statsE.SettingsModal.subtaskProgressLabel') }}</span><div class="form-item__control"><el-switch :model-value="st.isShowSubTask" @change="v=>set({isShowSubTask:v})"/></div></div>
              <div class="form-item">
                <div class="form-item__meta">
                  <span class="form-item__label">{{ $t('statsE.SettingsModal.paperPlaneToggleLabel') }}</span>
                  <span class="tip">{{ $t('statsE.SettingsModal.paperPlaneDesc') }}</span>
                </div>
                <div class="form-item__control">
                  <el-switch :model-value="st.taskFlyAnimation !== false" @change="v=>set({taskFlyAnimation:v})"/>
                </div></div>
            </div>
            <div class="form">
              <div class="form-label">{{ $t('statsE.SettingsModal.calendarDisplaySection') }}</div>
              <div class="form-item"><span class="form-item__label">{{ $t('statsE.SettingsModal.weekStartLabel') }}</span>
                <div class="form-item__control">
                  <el-radio-group size="small" :model-value="st.weekStartDay" @change="v=>set({weekStartDay:v})" :aria-label="$t('statsE.SettingsModal.weekStartLabel')">
                    <!-- value must be the stable enum mon/sun -->
                    <el-radio-button value="mon">{{ $t('statsE.SettingsModal.weekStartMonday') }}</el-radio-button><el-radio-button value="sun">{{ $t('statsE.SettingsModal.weekStartSunday') }}</el-radio-button>
                  </el-radio-group>
                </div></div>
              <div class="form-item"><span class="form-item__label">{{ $t('statsE.SettingsModal.blurScheduleLabel') }}</span><div class="form-item__control"><el-switch :model-value="st.isShowCalendarPrivacyMode" @change="v=>set({isShowCalendarPrivacyMode:v})"/></div></div>
              <div class="form-item"><span class="form-item__label">{{ $t('statsE.SettingsModal.dimUncompletedLabel') }}</span><div class="form-item__control"><el-switch :model-value="st.isCalendarDimUncompleted" @change="v=>{set({isCalendarDimUncompleted:v})}"/></div></div>
              <div class="form-item"><span class="form-item__label">{{ $t('statsE.SettingsModal.fontSizeLabel') }}</span>
                <div class="form-item__control">
                  <el-radio-group size="small" :model-value="st.calendarFontSize" @change="v=>set({calendarFontSize:v})" :aria-label="$t('statsE.SettingsModal.fontSizeLabel')">
                    <el-radio-button v-for="f in enumOptions('calendarFontSize')" :key="f.v" :value="f.v">{{ $t(f.l) }}</el-radio-button>
                  </el-radio-group>
                </div></div>
            </div>
            <div class="form">
              <div class="form-label">{{ $t('statsE.SettingsModal.sidebarWeatherSection') }}</div>
              <div class="form-item">
                <div class="form-item__meta">
                  <span class="form-item__label">{{ $t('statsE.SettingsModal.showWeatherLabel') }}</span>
                  <span class="tip">{{ $t('statsE.SettingsModal.weatherPrivacyDesc') }}</span>
                </div>
                <div class="form-item__control">
                  <el-switch :model-value="st.weatherEnabled" @change="v=>set({weatherEnabled:v})"/>
                </div></div>
              <div class="form-item" v-if="st.weatherEnabled">
                <div class="form-item__meta">
                  <span class="form-item__label">{{ $t('statsE.SettingsModal.weatherDataSourceLabel') }}</span>
                  <span class="tip">{{ $t('statsE.SettingsModal.weatherFreeServicesDesc') }}</span>
                </div>
                <div class="form-item__control">
                  <el-select size="small" :model-value="st.weatherSource||'open-meteo'" @change="v=>set({weatherSource:v})" class="ctl-md">
                    <el-option v-for="o in enumOptions('weatherSource')" :key="o.v" :label="o.v === 'wttr' ? o.l : $t(o.l)" :value="o.v"/>
                  </el-select>
                </div></div>
              <div class="form-item" v-if="st.weatherEnabled">
                <div class="form-item__meta">
                  <span class="form-item__label">{{ $t('statsE.SettingsModal.cityLabel') }}</span>
                  <span class="tip">{{ $t('statsE.SettingsModal.provinceCityDesc') }}</span>
                </div>
                <div class="form-item__control">
                  <el-cascader size="small" class="ctl-lg" :options="cityOptions" filterable clearable
                               :placeholder="$t('statsE.SettingsModal.cityAutoLocateHint')" :model-value="cityPath" @change="onCityPick"/>
                </div></div>
            </div>
          </div>

          <!-- Shortcuts: key capture controls (child component, W5 wave 1; v-show stays here so tab switching/search visibility is unchanged) -->
          <settings-shortcuts-tab v-show="searching || tab==='shortcuts'" ref="shortcutsTab"/>

          <!-- Pomodoro (split into Focus & Goals + Alerts & Ambience) -->
          <div v-show="searching || tab==='tomato'" class="tab-panel">
            <div class="form">
              <div class="form-label">{{ $t('statsE.SettingsModal.pomodoroFocusSection') }}</div>
              <div class="form-item">
                <div class="form-item__meta">
                  <span class="form-item__label">{{ $t('statsE.SettingsModal.dailyGoalLabel') }}</span>
                  <span class="tip">{{ $t('statsE.SettingsModal.harvestGoalHint') }}</span>
                </div>
                <div class="form-item__control">
                  <el-input-number size="small" class="ctl-sm" :min="1" :max="50" :model-value="Number(st.dailyTomatoTarget)||8" :aria-label="$t('statsE.SettingsModal.dailyGoalLabel')"
                                   @change="v=>set({dailyTomatoTarget:v})"/>
                </div></div>
              <div class="form-item">
                <div class="form-item__meta">
                  <span class="form-item__label">{{ $t('loadR.thresholdLabel') }}</span>
                  <span class="tip">{{ $t('loadR.thresholdHint') }}</span>
                </div>
                <div class="form-item__control">
                  <el-input-number size="small" class="ctl-sm" :min="0" :max="50" :model-value="Number(st.dailyLoadWarnThreshold)||0" :aria-label="$t('loadR.thresholdLabel')"
                                   @change="v=>set({dailyLoadWarnThreshold:v||0})"/>
                </div></div>
              <div class="form-item">
                <div class="form-item__meta">
                  <span class="form-item__label">{{ $t('statsE.SettingsModal.focusLengthLabel') }}</span>
                  <span class="tip">{{ $t('statsE.SettingsModal.panelSyncHint') }}</span>
                </div>
                <div class="form-item__control">
                  <el-input-number size="small" class="ctl-sm" :min="5" :max="180" :model-value="Number(st.tomatoTime)||25" :aria-label="$t('statsE.SettingsModal.focusLengthLabel')"
                                   @change="v=>set({tomatoTime:v})"/>
                </div></div>
              <div class="form-item"><span class="form-item__label">{{ $t('statsE.SettingsModal.breakLengthLabel') }}</span>
                <div class="form-item__control">
                  <el-input-number size="small" class="ctl-sm" :min="1" :max="60" :model-value="Number(st.restTime)||5" :aria-label="$t('statsE.SettingsModal.breakLengthLabel')"
                                   @change="v=>set({restTime:v})"/>
                </div></div>
              <div class="form-item"><span class="form-item__label">{{ $t('statsE.SettingsModal.floatingWindowLabel') }}</span><div class="form-item__control"><el-switch :model-value="floatShown === null ? st.enableTomatoFloating !== false : floatShown" @change="setTomatoFloat"/></div></div>
              <div class="form-item">
                <span class="form-item__label">{{ $t('statsE.SettingsModal.pomodoroPanelLabel') }}</span>
                <div class="form-item__control"><button type="button" class="mini" @click="openPomodoroPanel">{{ $t('statsE.SettingsModal.openPanelBtn') }}</button></div></div>
            </div>
            <div class="form">
              <div class="form-label">{{ $t('statsE.SettingsModal.pomodoroAudioSection') }}</div>
              <div class="form-item"><span class="form-item__label">{{ $t('statsE.SettingsModal.completionNotifyLabel') }}</span><div class="form-item__control"><el-switch :model-value="sEnableNoti" @change="setTomatoNoti"/></div></div>
              <div class="form-item" :data-search-alias="$t('statsE.SettingsModal.soundSearchAlias')"><span class="form-item__label">{{ $t('statsE.SettingsModal.completionSoundLabel') }}</span>
                <div class="form-item__control form-item__control--inline">
                  <el-select size="small" :model-value="st.completeSound || 'confirm1'" @change="v=>set({completeSound:v})" class="ctl-md">
                    <el-option v-for="snd in confirmSoundOptions" :key="snd.id" :label="$t(snd.labelKey)" :value="snd.id"/>
                  </el-select>
                  <button type="button" class="mini" @click="previewCompleteSound">{{ $t('statsE.SettingsModal.soundPreviewBtn') }}</button>
                </div></div>
              <div class="form-item">
                <div class="form-item__meta">
                  <span class="form-item__label">{{ $t('statsE.SettingsModal.customSoundLabel') }}</span>
                  <span v-if="customAudioLabel" class="tip ctl-audio-name" :title="customAudioLabel">{{ customAudioLabel }}</span>
                </div>
                <div class="form-item__control form-item__control--inline">
                  <button type="button" class="mini" @click="pickCustomAudio">{{ isCustomNoise ? $t('statsE.SettingsModal.changeAudioBtn') : $t('statsH.SettingsModal.chooseAudio') }}</button>
                  <button v-if="isCustomNoise" type="button" class="mini" @click="clearCustomAudio">{{ $t('statsE.SettingsModal.resetDefaultBtn') || 'Reset' }}</button>
                </div></div>
              <div class="form-item"><span class="form-item__label">{{ $t('statsE.SettingsModal.noiseVolumeLabel') }}</span>
                <div class="form-item__control form-item__control--slider">
                  <el-slider size="small" class="ctl-slider" :min="0" :max="100" :model-value="noiseVolumePct" :aria-label="$t('statsE.SettingsModal.noiseVolumeLabel')"
                             @change="v=>set({whiteNoiseVolume:+v/100})"/>
                  <span class="tip ctl-slider__val">{{ noiseVolumePct }}%</span>
                </div></div>
            </div>
          </div>

          <!-- AI assistant tab (label renamed 2026-12-04 — it never contained CLI settings; key unchanged for persisted tab identity) -->
          <settings-ai-tab v-if="tab==='ai' || searching" v-show="searching || tab==='ai'"/>

          <!-- Unified Connections hub (renamed from "Sync & Devices"; 2026-12-04): Phone/Web Companion +
               Desktop-to-Desktop LAN + the browser/editor extensions section (the former Capture tab)
               in ONE view. Legacy 'cross' AND 'capture' tab keys remap to 'sync' (see resolveLegacyTab). -->
          <div v-if="tab==='sync' || tab==='cross' || searching" v-show="searching || tab==='sync' || tab==='cross'" class="sync-hub-wrap">
            <settings-sync-tab v-if="tab==='sync' || searching" v-show="searching || tab==='sync' || tab==='cross'" @open-updates="tab='about'"/>
          </div>
          <!-- Data management tab (child component); the DOM order matches the tab order: tomato → sync → data → about -->
          <settings-data-tab v-show="searching || tab==='data'"/>
          <!-- About & Feedback (consolidated: one App & Updates card + one Feedback & Diagnostics card) -->
          <div v-show="searching || tab==='about'" class="tab-panel">
            <div class="form">
              <div class="form-label">{{ $t('statsE.SettingsModal.aboutAppSection') }}</div>
              <div class="form-item">
                <div class="form-item__meta">
                  <span class="form-item__label">{{ $t('statsE.SettingsModal.aboutLead', { v: appVersion }) }}</span>
                  <span class="tip">{{ buildFingerprint }}</span>
                </div>
                <div class="form-item__control form-item__control--inline">
                  <button type="button" class="mini" v-if="updActive" :disabled="updStatus === 'checking' || updStatus === 'downloading'" @click="checkUpdate">{{ $t('update.checkNow') }}</button>
                  <button type="button" v-if="updStatus === 'available'" class="mini" @click="downloadNow">{{ $t('update.downloadNow') }}</button>
                  <button type="button" v-else-if="updStatus === 'ready'" class="primary mini" @click="restartToUpdate">{{ $t('update.restartNow') }}</button>
                  <button type="button" class="mini" v-if="!updActive" @click="openReleases">{{ $t('update.openReleases') }}</button>
                </div></div>
              <div class="form-item form-item--bare" v-if="updStatus === 'downloading' || updStatus === 'available' || updStatus === 'error'">
                <span v-if="updStatus === 'downloading'" class="tip">{{ $t('update.downloading') }} {{ updPercent }}%</span>
                <span v-else-if="updStatus === 'available'" class="tip">{{ $t('update.available') }} v{{ updNewVersion }}</span>
                <span v-else-if="updStatus === 'error'" class="tip">{{ updInfo && updInfo._feedMissing ? $t('update.feedMissing') : $t('update.failedReason', { msg: String((updInfo && updInfo.message) || '').slice(0, 120) }) }}</span>
              </div>
              <div class="form-item" v-if="updActive"><span class="form-item__label">{{ $t('update.autoDownload') }}</span>
                <div class="form-item__control"><el-switch :model-value="st.autoDownloadUpdates !== false" @change="v=>set({autoDownloadUpdates:v})"/></div></div>
              <div class="form-item">
                <span class="form-item__label">{{ $t('statsE.SettingsModal.aboutSiteLabel') }}</span>
                <div class="form-item__control form-item__control--inline">
                  <button type="button" class="mini" @click="openOfficialSite">{{ $t('statsE.SettingsModal.aboutSiteBtn') }}</button>
                  <button type="button" class="mini" @click="openReleases">GitHub</button>
                </div></div>
              <div class="form-item form-item--bare">
                <div class="form-item__meta"><span class="tip">{{ $t('statsE.SettingsModal.aboutPrivacy') }}</span></div>
              </div>
            </div>
            <div class="form">
              <div class="form-label">{{ $t('statsE.SettingsModal.feedbackDiagSection') }}</div>
              <div class="form-item"><span class="form-item__label">{{ $t('statsE.SettingsModal.feedbackLabel') }}</span>
                <div class="form-item__control"><button type="button" class="mini" @click="feedback">{{ $t('statsE.SettingsModal.feedbackChannelsLabel') }}</button></div></div>
              <div class="form-item"><span class="form-item__label">{{ $t('statsH.SettingsModal.logsLabel') }}</span>
                <div class="form-item__control"><button type="button" class="mini" @click="openLogsDir">{{ $t('statsH.SettingsModal.openLogsDir') }}</button></div></div>
            </div>
          </div>

        </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script lang="ts">
/** Settings center -- industry settings-window shell (Linear/Notion/macOS System Settings pattern):
 *  full-screen base-modal (modal-container/modal-tablecloth--body) split into a 200px sidebar
 *  (search box + role=tab nav buttons + version label) and a right pane (48px header with the
 *  dialog title + close button, then the single .settings-modal-body scroll viewport).
 *  .tab-panel>.form>.form-label+.form-item rows in the body; all feature bindings preserved. */
import { appVersion } from '../utils/core.js' // W31 P1: the template's {{ appVersion }} string comes from the computed below
import { CONFIRM_SOUNDS, confirmUrl } from '../utils/mediaRegistry.js'
import { SETTING_ENUMS } from '../store/settings.js'
import dialogA11y from '../utils/dialogA11y.js'
import floatToggle from '../utils/floatToggleMixin.js'
import { CITY_OPTIONS, CITY_PATH_MAP } from '../utils/chinaRegions.js'
import { restoreSettingsTab, customAudioLabel, replayOnboarding } from './settings/settingsMisc.js' // structure-size ratchet: small pure helpers
import { SUPPORTED, getLocale, setLocale } from '../i18n/index.js'
import SettingsShortcutsTab from './settings/SettingsShortcutsTab.vue'
import SettingsDataTab from './settings/SettingsDataTab.vue'
import SettingsSyncTab from './settings/SettingsSyncTab.vue'
import SettingsAiTab from './settings/SettingsAiTab.vue'
import { filterSettingsPanels } from './settings/settingsSearch.js'
import { resolveBuildFingerprint } from './settings/buildInfo.js' // structure-size ratchet: vite-define fingerprint resolver

/** Legacy settings-tab keys remapped after consolidation: 'cross'/'capture' -> 'sync', 'calendar' -> 'appearance'. */
const LEGACY_TAB_MAP = { cross: 'sync', capture: 'sync', calendar: 'appearance' }

export default {
  name: 'SettingsModal',
  mixins: [dialogA11y, floatToggle],
  components: { SettingsShortcutsTab, SettingsDataTab, SettingsSyncTab, SettingsAiTab },
  data () {
    const initialTab = restoreSettingsTab()
    return {
      tab: LEGACY_TAB_MAP[initialTab] || initialTab,
      searchQ: '',
      searching: false,
      searchEmpty: false,
      langOptions: SUPPORTED,
      nameDraft: '',
      updStatus: 'idle',
      updVersion: '',
      updActive: true,
      updPercent: 0,
      updNewVersion: '',
      updInfo: null, lockPwDraft: '' // password input binds a LOCAL draft, never st.securityLockPassword (the stored value is enc1:… ciphertext)
    }
  },
  watch: {
    userName: { immediate: true, handler (v) { this.nameDraft = v } },
    // The tomato-tab re-read of the float's real visibility lives in floatToggleMixin's own watcher.
    tab (v) {
      try { localStorage.setItem('settingsTab', v) } catch (e) { /* ignored */ }
      // Industry pattern (macOS/Linear): switching tabs resets the body scroll to top — opening a
      // new tab at the old offset reads as "stuck". One scroll viewport: .settings-modal-body.
      this.$nextTick(() => { const b = this.$el && this.$el.querySelector('.settings-modal-body'); if (b) b.scrollTop = 0 })
    },
    // Allow external callers (e.g. inbound LAN pair-request toast or SideNav sync button) to
    // switch directly to Connections even when SettingsModal is ALREADY open on another tab.
    '$store.state.ui.settingsModalTargetTab' (target) {
      if (!target) return
      const resolvedTarget = this.resolveLegacyTab(target)
      if (this.tabs.some(t => t[0] === resolvedTarget)) {
        this.searchQ = ''
        this.tab = resolvedTarget
      }
      this.$store.commit('ui/consumeSettingsTargetTab')
    }
  },
  computed: {
    /** Note: the computed name collides with the appVersion function in utils/core.js -- {{ appVersion }} in the template is a string;
     *  writing appVersion() would recursively call itself and report "appVersion is not a function" (this once broke the settings modal render) */
    appVersion () { return appVersion() },
    currentLocale () { return (this.$i18n && (this.$i18n as any).locale) || getLocale() },
    buildFingerprint () { /* W31 P1: version+SHA+channel — resolver in settings/buildInfo.js (structure-size ratchet) */ return resolveBuildFingerprint() },
    confirmSoundOptions () { return CONFIRM_SOUNDS },
    /** Settings enum options: derived from the SETTING_ENUMS schema in store/settings.js (do not hardcode options in the template) */
    enumOptions () { return key => SETTING_ENUMS[key] || [] },
    st () { return this.$store.state.settings },
    cityOptions () { return CITY_OPTIONS },
    cityPath () { return CITY_PATH_MAP[this.st.weatherCity] || [] },
    userName () {
      const u = this.$store.state.auth.user || {}
      return u.userNameDefault ? this.$t('statsA.core.offlineUser') : (u.userName || '')
    },
    // 8 balanced tabs (Calendar + List Display + Weather merged into Appearance & Display;
    // Capture merged into Connections). Legacy keys remap via resolveLegacyTab.
    tabs () {
      return [
        ['general', this.$t('statsE.SettingsModal.generalTab'), 'sliders'],
        ['appearance', this.$t('statsH.SettingsModal.tabAppearance'), 'palette'],
        ['shortcuts', this.$t('statsH.SettingsModal.tabShortcuts'), 'keyboard'],
        ['tomato', this.$t('statsH.SettingsModal.tabTomato'), 'timer'],
        ['ai', this.$t('aiSettings.tab'), 'sparkles'],
        ['sync', this.$t('sync.tab'), 'plug'],
        ['data', this.$t('statsH.SettingsModal.tabData'), 'database'],
        ['about', this.$t('statsE.SettingsModal.aboutTab'), 'info']
      ]
    },
    /** Header breadcrumb: the label of the active tab, rendered next to the "Settings" title. */
    activeTabLabel () {
      const cur = this.tabs.find(t => t[0] === this.tab)
      return cur ? cur[1] : ''
    },
    localDescLines: {
      get () { return this.st.todoDescriptionDisplayLineNumber },
      set (v) { this.set({ todoDescriptionDisplayLineNumber: v }) }
    },
    sEnableNoti () { return this.$store.state.tomato.enableNotification !== false },
    isCustomNoise () { const f = this.st.whiteNoiseAudio || ''; return f.startsWith('file:') || f.startsWith('local:') },
    noiseVolumePct () { return Math.round((Number(this.st.whiteNoiseVolume) || 0) * 100) },
    customAudioLabel () { return customAudioLabel(this.st.whiteNoiseAudio, this._customNoiseName || this.$t('statsE.SettingsModal.selectedCount')) }
  },
  beforeUnmount () {
    this._isDestroyed = true
    if (this._updUn) { this._updUn(); this._updUn = null }
    if (this._maskTimer) clearTimeout(this._maskTimer)
    if (this._searchMo) { this._searchMo.disconnect(); this._searchMo = null }
    if (this._searchMoTimer) { clearTimeout(this._searchMoTimer); this._searchMoTimer = null }
    document.removeEventListener('click', this.maskClickHide)
  },
  methods: {
    /* Legacy tab-key remap: 'cross'/'capture' -> 'sync', 'calendar' -> 'appearance'. */
    resolveLegacyTab (t) { return LEGACY_TAB_MAP[t] || t },
    /* Replay onboarding — settings/settingsMisc.js (structure-size ratchet) */
    replayOnboarding () { return replayOnboarding(this) },
    /* Sidebar navigation + roving-tabindex keyboard model (Up/Down/Home/End) */
    selectTab (key) {
      if (this.searching) this.clearSearch()
      if (this.tab !== key) this.tab = key
    },
    moveNav (step) {
      const n = this.tabs.length
      if (!n) return
      let i = this.tabs.findIndex(t => t[0] === this.tab)
      i = step === 'home' ? 0 : step === 'end' ? n - 1 : Math.min(n - 1, Math.max(0, i + (step > 0 ? 1 : -1)))
      if (this.tabs[i][0] !== this.tab) this.tab = this.tabs[i][0]
      this.$nextTick(() => { const b = this.$el && this.$el.querySelector('.settings-nav__item.is-active'); if (b) b.focus() })
    },
    /* Passive wheel hook: nested scrollers keep default overscroll-behavior so Chromium chains to body natively */
    onBodyWheel (e) { if (!e || !e.target || !e.target.closest || !e.target.closest('[data-scroll-nested]')) return },
    /* Settings search: filters setting rows across all tabs (aligned with the VS Code/TickTick settings-search convention).
       Implementation = DOM-level filtering: while searching, all tab panels are expanded and rows are matched on "label + control text + owning section";
       clearing restores the current tab view. The pure filtering core lives in settings/settingsSearch.js. */
    applySearchFilter () {
      const q = String(this.searchQ || '').trim().toLowerCase()
      this.searching = q.length > 0
      this.$nextTick(() => {
        const panels = document.querySelectorAll('.settings-modal-body .tab-panel')
        const totalHits = filterSettingsPanels(panels, q)
        this.searchEmpty = this.searching && totalHits === 0
      })
    },
    clearSearch () {
      this.searchQ = ''
      this.searching = false
      this.applySearchFilter()
    },
    /* [W8] Esc in the settings search: clear a live query first, close only when empty
       (the .stop keeps the dialog-level Esc handler from double-firing) */
    onSearchEsc () {
      if (this.searchQ) { this.clearSearch(); return }
      this.close()
    },
    /* [W8] hardware-accel needs a RESTART to apply — announce it on toggle (the title tip alone
       never reached switch/keyboard users; kept as the hover hint) */
    setHwAccel (v) {
      this.set({ enableHardwareAcceleration: v })
      this.$message.info(this.$t('statsE.SettingsModal.hwAccelRestartToast'))
    },
    close () {
      // Shortcut dirty-state lives in the child tab (always mounted via v-show, so the ref is stable after mount)
      const sc = this.$refs.shortcutsTab
      if (sc && sc.isDirty()) {
        // [W79-F3] re-entry latch: the mask click, the document click listener, Esc and the
        // close-x all funnel into close(), and each re-entry while the $confirm dialog is open
        // stacked ANOTHER identical dialog on top. One dialog only: latch before $confirm, clear
        // in both outcomes (resolve = discard+close, reject = user backed out, door reopens).
        if (this._discardConfirmOpen) return
        this._discardConfirmOpen = true
        this.$confirm(this.$t('statsE.SettingsModal.scDiscardConfirm'), this.$t('statsH.SettingsModal.tabShortcuts'), { type: 'warning' })
          .then(() => {
            this._discardConfirmOpen = false
            sc.discard()
            this.$store.commit('ui/toggleSettings', false)
          }).catch(() => { this._discardConfirmOpen = false })
        return
      }
      this.$store.commit('ui/toggleSettings', false)
    },
    maskClickHide (e) {
      if (e.target && e.target.classList &&
          (e.target.classList.contains('modal-container') || e.target.classList.contains('modal-tablecloth'))) this.close()
    },
    bindMaskOnce () { this._maskTimer = setTimeout(() => { this._maskTimer = null; if (this._isDestroyed) return; document.addEventListener('click', this.maskClickHide) }, 300) },
    /* Re-run filter (120ms debounce) when async rows mount while searching */
    bindSearchMutationObserver () {
      if (typeof MutationObserver === 'undefined') return
      const body = this.$el && this.$el.querySelector('.settings-modal-body')
      if (!body) return
      this._searchMo = new MutationObserver(() => {
        if (!this.searching || this._isDestroyed) return
        if (this._searchMoTimer) clearTimeout(this._searchMoTimer)
        this._searchMoTimer = setTimeout(() => { this._searchMoTimer = null; if (!this._isDestroyed && this.searching) this.applySearchFilter() }, 120)
      })
      this._searchMo.observe(body, { childList: true, subtree: true })
    },
    saveName () {
      if (!String(this.nameDraft || '').trim()) this.nameDraft = this.userName // empty input does not save; echo the original name back
      // [W72-F1] an untouched draft holds the TRANSLATED default-user label ($t('statsA.core.offlineUser'));
      // persisting it on blur wrote userRenamed:true and defeated the core.js default-name migration forever.
      // Mount-time snapshot + no-op when the trimmed draft is unchanged (same pattern as the shortcuts tab's _shortcutSnapshot).
      if (String(this.nameDraft || '').trim() === this._nameDraftSnapshot) return
      this.renameUser(this.nameDraft)
    },
    set (patch) {
      this.$store.dispatch('settings/update', patch).then(r => { if (r && r.ok === false) this.$message.error(this.$t('statsE.SettingsModal.settingsSaveFailed')) }) // goes through the action to sync to config.json (launch-at-startup/hardware accel etc.); ok:false = config write failed — honest error toast, never silent
      // Thin call (P1-1, maint/dw 2026-09-23): the tomato-duration mirror moved INTO the
      // settings/update action (store/settings.js tomatoLedgerPatch) — the action is now the single
      // bridge every inbound path (settings page / CLI / LAN sync / DB restore) converges through.
    },
    getLocale,
    async loadUpdStatus () {
      try {
        const r = await window.todoAPI.updaterStatus()
        this.updActive = r.active !== false
        this.updVersion = r.version
        if (r.status) this.applyUpdStatus(r)
      } catch (e) { /* browser host has no such channel */ }
    },
    applyUpdStatus (r) {
      this.updStatus = r.status
      this.updInfo = r && r.lastCheckError && r.lastCheckError.kind === 'FEED_MISSING' ? { _feedMissing: true } : ((r && r.info) || null)
      if (r.status === 'checking') this.updPercent = 0
      if (r.info && r.info.percent != null) this.updPercent = r.info.percent
      if (r.info && r.info.version) this.updNewVersion = r.info.version
    },
    async checkUpdate () {
      if (this.updStatus === 'checking' || this.updStatus === 'downloading') return
      // 点击即给过程反馈:网络慢时检查可能耗时数秒,不能让按钮看起来"没反应"
      this.updStatus = 'checking'
      this.$message.info(this.$t('update.checking'))
      try {
        const r = await window.todoAPI.checkForUpdates()
        if (r) this.applyUpdStatus(r)
        if (r && r.active === false) this.$message.info(this.$t('update.devEnv'))
        if (r && r.status === 'uptodate') this.$message.success(this.$t('update.upToDate'))
        if (r && r.status === 'error') r.lastCheckError && r.lastCheckError.kind === 'FEED_MISSING' ? this.$message.info(this.$t('update.feedMissing')) : this.$message.error(this.$t('update.failedReason', { msg: String((r.info && r.info.message) || '').slice(0, 120) }))
        // [D15-A15] a REJECTED check in a packaged build is a real failure (network down, update
        // server unreachable, IPC error) — it used to be swallowed as a benign "dev environment"
        // notice. Only the resolved `active === false` reply means "no updater in this build";
        // a throw is reported like any other error status, with the reason.
      } catch (e) {
        this.updStatus = 'idle'
        this.$message.error(this.$t('update.failedReason', { msg: String((e && e.message) || e || '').slice(0, 120) }))
      }
    },
    async restartToUpdate () {
      const okq = await window.todoAPI.quitAndInstall()
      if (!okq) this.$message.error(this.$t('update.failed'))
    },
    async downloadNow () {
      const ok = await window.todoAPI.downloadUpdate()
      if (!ok) this.$message.error(this.$t('update.failed'))
    },
    openReleases () {
      if (window.todoAPI.openExternal) window.todoAPI.openExternal('https://github.com/ardss/pickdone/releases/latest')
    },
    openSyncSettings () { this.clearSearch(); this.tab = 'sync' },
    openOfficialSite () {
      if (window.todoAPI.openExternal) window.todoAPI.openExternal('https://pickdone.app')
    },
    onLangChange (locale) {
      setLocale(locale)
      this.$message.success(this.$t(locale === 'en-US' ? 'update.switchedToEn' : 'statsH.SettingsModal.switchedToZh'))
    },
    renameUser (v) {
      const name = String(v || '').trim()
      if (!name) return
      // [fix 2026-10-09] blur on an untouched field must not toast "updated" — same-value renames
      // are a no-op (the watcher also re-echoes nameDraft from the store)
      const u = this.$store.state.auth.user || {}
      if (name === String(u.userName || '')) return
      this.$store.commit('auth/patchUser', { userName: name, userNameDefault: false, userRenamed: true })
      this.$message.success(this.$t('statsE.SettingsModal.usernameUpdatedMsg'))
    },
    onCityPick (v) {
      this.set({ weatherCity: Array.isArray(v) ? v[v.length - 1] : '' })
    },
    onLockToggle (v) { // security-lock.js: no stored password accepts ANY lock-screen input (`if (!expected) return true`) — enabling without one is false protection
      if (v && !this.st.securityLockPassword) { this.$message.warning(this.$t('statsE.SettingsModal.lockNeedsPassword')); return } this.set({ enableSecurityLock: v })
    },
    async saveLockPassword (v) { // empty v = untouched/cleared field: never overwrite the stored ciphertext with '' or enc('') (silent wipe) — changing = type a NEW password
      try { if (!v) return; const enc = await window.todoAPI.encryptSecret(v); this.set({ securityLockPassword: enc }); this.lockPwDraft = ''; this.$message.success(this.$t('statsE.SettingsModal.lockPasswordSaved')) } // encryption-unavailable refusal must surface, never a plaintext fallback
    catch (e) {
      console.error('[Settings] secure encryption unavailable, lock password not saved', e) // 加密服务不可用,密码未保存,必须告知用户
      this.$message.error(this.$t('statsE.SettingsModal.lockPasswordSaveFailed')); }
    },
    setLockTest () {
      // Real lock: the main process hides the main window and shows the lock screen (validation happens in the main process)
      this.set({})
      this.$store.commit('ui/toggleSettings', false)
      window.todoAPI.lockApp()
    },
    /* [W8 exemption, verified] tomato/patch is NOT a drift path: enableNotification is tomato-blob
       owned (not a TOMATO_LEDGER_KEY, never read from settings state) and tomato/patch persists the
       whole runtime blob every write — no J4-style mirrored-settings drift possible here. */
    async setTomatoNoti (v) { this.$store.commit('tomato/patch', { enableNotification: v }) },
    /* The desktop-float switch lives in utils/floatToggleMixin.js (mirrors the WINDOW, not the setting). */
    pickCustomAudio () {
      window.todoAPI.pickAudioFile().then(r => {
        if (!r) return
        if (typeof r === 'string') { // Legacy main process only returned absolute paths (not servable by protocol, unplayable during focus): kept for compatibility only
          this.set({ whiteNoiseAudio: 'file:' + encodeURIComponent(r) })
          this._customNoiseName = r
          this.$message.success(this.$t('statsE.SettingsModal.selectedPrefix') + r)
          return
        }
        // New contract: the main process copies the file into userData/files and returns {name,key} → 'local:<key>' is servable by the local:// protocol (Range)
        this.set({ whiteNoiseAudio: 'local:' + r.key })
        this._customNoiseName = r.name
        this.$message.success(this.$t('statsE.SettingsModal.selectedPrefix') + r.name)
      }).catch(e => {
        // White-noise size gate: picking an over-quota file makes the main process REJECT (normal path
        // for >50MB audio, not an edge case) — the old catchless chain left the user with zero feedback
        console.error('[Settings] custom white-noise pick rejected', e)
        this.$message.error(this.$t('statsH.main.actionFailedMsg') + ((e && e.message) || ''))
      })
    },
    clearCustomAudio () {
      this._customNoiseName = ''
      this.set({ whiteNoiseAudio: '' })
    },
    openPomodoroPanel () {
      this.$store.commit('ui/toggleSettings', false)
      this.$store.commit('ui/toggleTomatoPanel', true)
    },
    previewCompleteSound () {
      const st = this.$store.state.settings
      // Preview sound = the actual completion sound (settings.completeSound), always — the old white-noise override made the button play the wrong file
      const src = confirmUrl(st.completeSound)
      try { new Audio(src).play().catch(() => {}) } catch (e) { /* no-op */ }
    },
    feedback () {
      // Open the in-app feedback dialog (it builds a pre-filled GitHub issue on submit). Until
      // 2026-12-03 this button opened the issues page directly and ui/openFeedback had no caller,
      // so the dialog was unreachable dead UI.
      this.$store.commit('ui/openFeedback')
    },
    openLogsDir () {
      if (window.todoAPI && typeof window.todoAPI.openLogsDir === 'function') window.todoAPI.openLogsDir()
    }
  },
  mounted () {
    // [W8] one-shot tab target (ui/openSettingsAt): honor it over the remembered last tab, then
    // clear it. No target = keep the last-visited memory exactly as before. Legacy 'cross'/
    // 'capture' targets remap onto the Connections hub.
    const target = this.$store.state.ui.settingsModalTargetTab
    const resolvedTarget = this.resolveLegacyTab(target)
    if (resolvedTarget && this.tabs.some(t => t[0] === resolvedTarget)) this.tab = resolvedTarget
    if (target) this.$store.commit('ui/consumeSettingsTargetTab')
    this.bindMaskOnce()
    this.bindSearchMutationObserver()
    // [W72-F1] snapshot the mount-time name draft (the translated default label for an offline user):
    // a blur on an untouched field must not persist that label as a user rename
    this._nameDraftSnapshot = String(this.nameDraft || '').trim()
    this.loadUpdStatus()
    if (window.todoAPI.onUpdaterEvent) this._updUn = window.todoAPI.onUpdaterEvent(d => this.applyUpdStatus(d))
  },

}
</script>
<style>
/* Global (unscoped) styles extracted verbatim to settings/settingsModal.css (structure-size ratchet) */
@import "./settings/settingsModal.css";
</style>
