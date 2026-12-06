/* ===========================================================
 *  让仓鼠飞 · 内嵌精灵数据
 *
 *  两张像素图都很小（<1KB），直接以 base64 data URI 内嵌，
 *  这样部署到静态托管时不用额外请求图片，也避免路径问题。
 *
 *  来源（均为 CC0，详见 CREDITS.md）：
 *   · 弹弓  Pixor Free Library / Frakassets
 *   · 仓鼠  OpenGameArt "World's Strongest Hamster" / mutantleg
 *          （原图带绿幕底，已抠成透明通道）
 * =========================================================== */
(function (root) {
  'use strict';

  var HAMSTER = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAA4klEQVR42oVToRECMRD8TiKQyEgEIhIZgaCALwKJRCApAEEJFEIBFBBBCWH2mGV2Qv6SmZ3k7/Y2e/lkmmSct+sKYH3fb6qizXcHko85WQHm5ykbNOYKYFx30Yivy6G+b7MBa8SQc4t1Z+xEAazVibsziCxkC/q96ARBdcB+eS7qoCsAIkVILqUYKMDixYNEgi4wH+PKwJhbjGSMXwKJIQSDxroCJEAAYKFCz+JPhMo555+ICtHZ8DKllEykFQIQG15lklWIQIx59x3o/W9doB33IbFH/kbapfjwIbFHxegZfwAZcV3EMXaxFgAAAABJRU5ErkJggg==';

  var SLINGSHOT = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAABCklEQVR42mNgGAVEAD02rv8gTCv1BA2bk2UDxsQYClJT7aELxlRxBMwBxPoKpCbBQJW6DgAZeMLK6r8ZgwpBA0FqZkrZ/adaNMBCgFQHgBxNVQeADCXkCJjlIJpqDsAWDSCszMCJgmHiVA1+9JQNokGOKGK2+98VZADHGcYqYDGY5VT1PTZHgHy6pMIXjEGWgzBIjGaWY8vfMItB2EdWBm45zRyAHgogS5ExTX2PKxRgCZAuvsfmCFD2hFlMF8vRHQFyAFXLfXJCYUAcgFxCDojlow6wl+H/v2NWEhjPLvX53xBh+x8kNnIcgOwIkAMGzHKYAwbUEQNi+WgUDIoooHoHhB5dtlGADQAAoTpJ8lza0+AAAAAASUVORK5CYII=';

  root.SPRITE_DATA = {
    hamster: HAMSTER,
    slingshot: SLINGSHOT
  };
})(typeof window !== 'undefined' ? window : this);
