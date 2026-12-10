/* =====================================================================
   BOOT: runs last, after every file above has defined its parts
   ===================================================================== */
const hotBoot = window.claude && window.claude.hot;
if (hotBoot && typeof hotBoot.ready === 'function') hotBoot.ready(start);
else start((hotBoot && hotBoot.data) || {});
