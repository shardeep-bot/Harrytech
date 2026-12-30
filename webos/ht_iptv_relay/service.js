'use strict';
/* the webOS face of relay.js: the app calls open / stats / close over the TV's service bus */
var Service = require('webos-service');
var Relay = require('./relay.js');
var Pair = require('./pair.js');
var picture = require('./img.js');

var service = new Service('com.harrytech.iptv.relay'), awake = null;
function hold() { if (!awake) service.activityManager.create('ht-relay', function (a) { awake = a; }); }        // or the TV stops an idle service
function release() { if (awake && !pair.active()) { var a = awake; awake = null; service.activityManager.complete(a); } }
var relay = new Relay({ onStop: release });
var pair = Pair({ onStop: release });

service.register('open', function (message) {
    var p = message.payload || {};
    hold();
    relay.open(p.url, p.agent, function (r) {
        message.respond(r ? { returnValue: true, id: r.id, url: r.url, node: process.version } : { returnValue: false, errorText: 'no stream address' });
    }, p.reserve, p.smart, p.audio);
});
service.register('stats', function (message) { var s = relay.stats((message.payload || {}).ahead); s.returnValue = true; message.respond(s); });
service.register('close', function (message) { relay.close((message.payload || {}).id); message.respond({ returnValue: true }); });
service.register('img', function (message) { picture((message.payload || {}).url, function (data) { message.respond({ returnValue: !!data, data: data || '' }); }); });

/* sign-in from a phone, while the sign-in screen is shown */
service.register('pairStart', function (message) { hold(); pair.start(function (url) { message.respond({ returnValue: true, url: url }); }); });
service.register('pairPoll', function (message) { message.respond({ returnValue: true, details: pair.poll() }); });
service.register('pairResult', function (message) { pair.result((message.payload || {}).error); message.respond({ returnValue: true }); });
service.register('pairStop', function (message) { pair.stop(); message.respond({ returnValue: true }); });
