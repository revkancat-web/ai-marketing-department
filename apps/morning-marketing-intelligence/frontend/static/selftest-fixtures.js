// Test files for static/selftest.html only. The app itself has no demo data.
(function () {
  'use strict';
  window.MMI_FIXTURES = {
    searchTerms: 'Search terms report\n1 October 2026 - 31 October 2026\n' +
      'Search term,Match type,Campaign,Ad group,Clicks,Impr.,Cost,Conversions,Currency code\n' +
      'emergency dentist near me,Phrase match,DEMO Search - Generic,Emergency,412,"3,950","18,420.00",31,INR\n' +
      'dentist open sunday,Phrase match,DEMO Search - Generic,Emergency,188,"2,210","8,960.50",9,INR\n' +
      'demodent clinic,Exact match,DEMO Search - Brand,Brand,240,"1,020","2,150.00",28,INR\n' +
      'demodent reviews,Phrase match,DEMO Search - Brand,Brand,61,540,610.00,3,INR\n' +
      'free dental checkup,Broad match,DEMO Search - Generic,Checkups,155,"4,800","6,240.00",0,INR\n' +
      'free teeth cleaning near me,Broad match,DEMO Search - Generic,Checkups,97,"3,100","4,115.75",0,INR\n' +
      'dental assistant jobs,Broad match,DEMO Search - Generic,Checkups,83,"2,400","3,380.00",0,INR\n' +
      'dentist jobs hiring,Broad match,DEMO Search - Generic,Checkups,44,"1,300","1,720.00",0,INR\n' +
      'teeth whitening cost,Phrase match,DEMO Search - Cosmetic,Whitening,131,"2,050","5,890.00",6,INR\n' +
      'teeth whitening at home kit,Broad match,DEMO Search - Cosmetic,Whitening,120,"3,600","4,980.00",0,INR\n' +
      'dental implants price,Phrase match,DEMO Search - Implants,Implants,96,"1,450","7,310.00",5,INR\n' +
      'how to fix chipped tooth diy,Broad match,DEMO Search - Cosmetic,Whitening,52,"1,900","1,450.00",0,INR\n' +
      'emergency dentist,Exact match,DEMO Search - Generic,Emergency,230,"2,600","10,120.00",17,INR\n' +
      'root canal specialist,Phrase match,DEMO Search - Generic,Emergency,40,610,"2,240.00",2,INR\n' +
      'Total: Search terms,,,,"1,949","31,530","77,586.25",101,\nTotal: Account,,,,"2,410","40,200","92,100.00",118,\n',
    campaigns: 'Campaign performance report\n1 October 2026 - 31 October 2026\n' +
      'Campaign,Campaign status,Budget,Budget type,Cost,Clicks,Impr.,Conversions,Conv. value,Search lost IS (budget),Currency code\n' +
      'DEMO Search - Brand,Enabled,150.00,Daily,"4,520.00",640,"3,900",62,"186,000.00",0.00%,INR\n' +
      'DEMO Search - Generic,Enabled,"1,800.00",Daily,"55,310.00","1,980","38,500",71,"213,000.00",34.10%,INR\n' +
      'DEMO Search - Cosmetic,Enabled,900.00,Daily,"14,200.00",720,"16,800",11,"33,000.00",2.50%,INR\n' +
      'DEMO Search - Implants,Enabled,"1,200.00",Daily,"9,880.00",310,"7,400",7,"84,000.00",< 10%,INR\n' +
      'DEMO PMax - Leads,Enabled,"2,000.00",Daily,"61,900.00","2,450","96,000",38,"114,000.00",18.20%,INR\n' +
      'Total: Campaigns,,,,"145,810.00","6,100","162,600",189,"630,000.00",,\n',
    campaignsPrev: 'Campaign performance report\n31 August 2026 - 30 September 2026\n' +
      'Campaign,Campaign status,Budget,Budget type,Cost,Clicks,Impr.,Conversions,Conv. value,Search lost IS (budget),Currency code\n' +
      'DEMO Search - Brand,Enabled,150.00,Daily,"4,300.00",610,"3,700",64,"192,000.00",0.00%,INR\n' +
      'DEMO Search - Generic,Enabled,"1,800.00",Daily,"47,900.00","1,890","36,100",82,"246,000.00",21.40%,INR\n' +
      'DEMO Search - Cosmetic,Enabled,900.00,Daily,"13,100.00",690,"15,900",14,"42,000.00",1.80%,INR\n' +
      'DEMO Search - Implants,Enabled,"1,200.00",Daily,"10,400.00",330,"7,800",9,"108,000.00",< 10%,INR\n' +
      'DEMO PMax - Leads,Enabled,"2,000.00",Daily,"52,800.00","2,210","88,000",47,"141,000.00",9.70%,INR\n' +
      'Total: Campaigns,,,,"128,500.00","5,730","151,500",216,"729,000.00",,\n',
    tracking: 'Conversion actions\n' +
      'Conversion action,Action optimization,Conversion source,Count,Category,Tracking status,Conversions\n' +
      'Lead form submit,Primary action,Website,Every,Submit lead form,Recording conversions,96\n' +
      'GA4 generate_lead,Primary action,Google Analytics 4 (web),One,Submit lead form,Recording conversions,91\n' +
      'Calls from ads,Primary action,Call from Ads,One,Phone call lead,No recent conversions,0\n' +
      'Thank-you page view,Secondary action,Website,One,Page view,Recording conversions,240\n' +
      'lead form submit,Secondary action,Website,One,Submit lead form,Inactive,0\n',
    keywords: 'Search keyword report\n1 October 2026 - 31 October 2026\n' +
      'Keyword,Match type,Campaign,Ad group,Status,Quality Score,Impr.\n' +
      'emergency dentist,Exact match,DEMO Search - Generic,Emergency,Enabled,7,"2,600"\n' +
      'emergency dentist,Exact match,DEMO Search - Generic,Emergency 24h,Enabled,5,310\n' +
      '+dentist +sunday,Broad match,DEMO Search - Generic,Emergency,Enabled,4,120\n' +
      'teeth whitening cost,Phrase match,DEMO Search - Cosmetic,Whitening,Enabled,3,"2,050"\n' +
      'dental implants price,Phrase match,DEMO Search - Implants,Implants,Eligible (Low search volume),--,0\n' +
      'root canal specialist,Phrase match,DEMO Search - Generic,Emergency,Enabled,6,0\n',
    ads: 'Ad report\n1 October 2026 - 31 October 2026\n' +
      'Campaign,Ad group,Final URL,Headline 1,Headline 2,Headline 3,Headline 4,Description 1,Description 2,Ad strength,Approval status\n' +
      'DEMO Search - Generic,Emergency,https://www.example.com/emergency,Emergency Dentist Today,Open 7 Days a Week,Book in 60 Seconds,Same-Day Appointments,Pain relief and same-day emergency care from experienced dentists.,Call now or book online.,Good,Approved\n' +
      'DEMO Search - Cosmetic,Whitening,http://www.example.com/whitening,Professional Teeth Whitening Results,Teeth Whitening,teeth whitening,,Brighter smile in one visit.,,Poor,Approved (limited)\n' +
      'DEMO Search - Implants,Implants,,Dental Implants,Free Consultation,,,Natural-looking implants placed by specialists.,Finance options available.,Average,Disapproved\n',
    portfolio: 'Client,Platform,Owner,Monthly budget,Spend to date,Conversions,Target CPA,Currency code\n' +
      'DEMO Client A,Google Ads,Owner 1,"120,000","71,500",88,900,INR\n' +
      'DEMO Client B,Google Ads,Owner 1,"80,000","31,000",12,"1,500",INR\n' +
      'DEMO Client C,Meta Ads,Owner 2,"40,000","29,800",41,700,INR\n' +
      'DEMO Client D,Microsoft Ads,Owner 2,"25,000","8,200",0,"1,200",INR\n'
  };
})();
